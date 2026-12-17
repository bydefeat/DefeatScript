import { createCipheriv } from "node:crypto"
import { deriveTreeSecret } from "@/discord/voice/dave/crypto"
import { createMember, fail, Group, type Member, type Proposal, parseMessage } from "@/discord/voice/dave/mls"
import { cat, equal, hex, Reader, u8, u64 } from "@/discord/voice/dave/tls"

export const DAVE_VERSION = 1

export const uleb128 = (n: number): Uint8Array => {
  const out: number[] = []
  for (; n >= 0x80; n = Math.floor(n / 0x80)) out.push(0x80 | (n & 0x7f))
  out.push(n)
  return Uint8Array.from(out)
}

export const encryptFrame = (key: Uint8Array, nonce: number, frame: Uint8Array): Uint8Array => {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, nonce, true)
  const cipher = createCipheriv("aes-128-gcm", key, iv)
  const body = cat(cipher.update(frame), cipher.final())
  const n = uleb128(nonce)
  return cat(body, cipher.getAuthTag().subarray(0, 8), n, u8(8 + n.length + 3), u8(0xfa), u8(0xfa))
}

export const senderBaseSecret = (group: Group, userId: string) =>
  group.export("Discord Secure Frames v0", u64(BigInt(userId)).reverse(), 16)

const isSilence = (f: Uint8Array) => f.length === 3 && f[0] === 0xf8 && f[1] === 0xff && f[2] === 0xfe

interface Ratchet {
  base: Uint8Array
  secret: Uint8Array
  generation: number
  key: Uint8Array
}

export class DaveSession {
  readonly userId: string
  readonly channelId: string
  private version = 0
  private group?: Group
  private pending?: Group
  private readonly send: (op: number, d: unknown) => void
  private readonly sendBinary: (op: number, data: Uint8Array) => void
  private readonly onError: (error: unknown) => void
  private externalSender?: Uint8Array
  private member?: Member
  private recognized = new Set<string>()
  private transitions = new Map<number, { version: number; base?: Uint8Array }>()
  private recovering = false
  private ratchet?: Ratchet
  private frames = 0

  constructor(
    userId: string,
    channelId: string,
    send: (op: number, d: unknown) => void,
    sendBinary: (op: number, data: Uint8Array) => void,
    onError: (error: unknown) => void,
  ) {
    this.userId = userId
    this.channelId = channelId
    this.send = send
    this.sendBinary = sendBinary
    this.onError = onError
  }

  onJson(op: number, d: Record<string, unknown>): void {
    if (op === 4) this.init(Number(d.dave_protocol_version ?? 0))
    else if (op === 11) for (const id of (d.user_ids as string[]) ?? []) this.recognized.add(id)
    else if (op === 13) this.recognized.delete(d.user_id as string)
    else if (op === 21) this.prepare(d.transition_id as number, d.protocol_version as number)
    else if (op === 22) this.execute(d.transition_id as number)
    else if (op === 24 && Number(d.epoch) === 1) this.init(d.protocol_version as number)
  }

  onBinary(op: number, data: Uint8Array): void {
    if (op === 25) {
      this.externalSender = data
      if (!this.group && !(this.pending && equal(this.pending.externalSenders[0] as Uint8Array, data)))
        this.createPending()
    } else if (op === 27) this.proposals(new Reader(data))
    else if (data.length >= 2 && op === 29) this.commit(new Reader(data).u16(), data.subarray(2))
    else if (data.length >= 2 && op === 30) this.welcome(new Reader(data).u16(), data.subarray(2))
  }

  encrypt(frame: Uint8Array): Uint8Array {
    const r = this.ratchet
    if (!r || isSilence(frame)) return frame
    const n = ++this.frames
    for (const generation = Math.floor(n / 2 ** 24); r.generation < generation; ) {
      r.secret = deriveTreeSecret(r.secret, "secret", r.generation++, 32)
      r.key = deriveTreeSecret(r.secret, "key", r.generation, 16)
    }
    return encryptFrame(r.key, n >>> 0, frame)
  }

  private init(version: number) {
    this.version = version
    this.group = undefined
    this.pending = undefined
    this.member = undefined
    this.recovering = false
    if (version > 0) {
      this.member = createMember(this.userId)
      this.sendBinary(26, this.member.keyPackage)
      this.createPending()
    } else this.prepare(0, 0)
  }

  private createPending() {
    this.pending =
      this.member && this.externalSender
        ? new Group(this.member, { groupId: u64(BigInt(this.channelId)), externalSender: this.externalSender })
        : undefined
  }

  private check(p: Proposal) {
    if (p.type !== 1) return
    const id = BigInt(`0x${hex(p.leaf.identity)}`).toString()
    if (id !== this.userId && !this.recognized.has(id)) throw new Error(`unexpected user ${id} in add proposal`)
  }

  private prepare(id: number, version: number) {
    const transition = { version, base: version && this.group ? senderBaseSecret(this.group, this.userId) : undefined }
    if (id === 0) return this.execute(id, transition)
    this.transitions.set(id, transition)
    this.send(23, { transition_id: id })
  }

  private execute(id: number, transition = this.transitions.get(id)) {
    if (!transition) return
    this.transitions.delete(id)
    this.version = transition.version
    if (transition.version === 0) this.group = this.pending = undefined
    const base = transition.base
    if (base && this.ratchet && equal(base, this.ratchet.base)) return
    this.ratchet = base && { base, secret: base, generation: 0, key: deriveTreeSecret(base, "key", 0, 16) }
    this.frames = 0
  }

  private proposals(r: Reader) {
    const group = this.pending ?? this.group
    if (!group) return
    try {
      const queue = new Map(group.proposals)
      if (r.u8() === 1) {
        const refs = r.list((r) => hex(r.vec()))
        if (new Set(refs).size !== refs.length || !refs.every((ref) => queue.delete(ref)))
          throw new Error("cannot revoke an unknown DAVE proposal")
      } else {
        const items = new Reader(r.vec())
        while (!items.done) {
          const p = group.proposal(items)
          if (!p.external) throw new Error("DAVE proposals must come from the voice gateway")
          if (queue.has(hex(p.ref))) throw new Error("duplicate DAVE proposal")
          queue.set(hex(p.ref), p.proposal)
        }
      }
      for (const p of queue.values()) this.check(p)
      const out = queue.size ? group.prepareCommit(queue) : undefined
      group.proposals = queue
      if (out) this.sendBinary(28, out.welcome ? cat(out.commit, out.welcome) : out.commit)
    } catch (e) {
      this.onError(e)
    }
  }

  private commit(id: number, data: Uint8Array) {
    const group = this.pending ?? this.group
    if (!group || (!this.group && !group.outbound.some((o) => equal(o.commit, data)))) return
    try {
      const refs = (parseMessage(new Reader(data)).commit?.proposals ?? []).map((p) =>
        p.ref ? hex(p.ref) : fail("DAVE commits must reference proposals"),
      )
      if (
        new Set(refs).size !== refs.length ||
        refs.length !== group.proposals.size ||
        !refs.every((r) => group.proposals.has(r))
      )
        throw new Error("DAVE commit does not cover the queued proposals")
      for (const p of group.proposals.values()) this.check(p)
      if (!group.commit(data)) return this.init(this.version)
      this.join(id, group)
    } catch (e) {
      this.invalid(id, e)
    }
  }

  private welcome(id: number, data: Uint8Array) {
    if (!this.member) return
    try {
      const group = new Group(this.member, data)
      if (!equal(group.groupId, u64(BigInt(this.channelId)))) throw new Error("welcome is for another DAVE group")
      const [sender, ...rest] = group.externalSenders
      if (!sender || rest.length || !this.externalSender || !equal(sender, this.externalSender))
        throw new Error("welcome has an unexpected external sender")
      for (const user of group.identities)
        if (user !== this.userId && !this.recognized.has(user)) throw new Error(`unexpected user ${user} in welcome`)
      this.join(id, group)
    } catch (e) {
      this.invalid(id, e)
    }
  }

  private join(id: number, group: Group) {
    this.group = group
    this.pending = this.member = undefined
    this.recovering = false
    this.prepare(id, this.version)
  }

  private invalid(id: number, error: unknown) {
    if (this.recovering) return
    this.onError(error)
    this.send(31, { transition_id: id })
    this.init(this.version)
    this.recovering = true
  }
}
