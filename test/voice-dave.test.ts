import { describe, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { createSocket } from "node:dgram"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DaveSession, encryptFrame, senderBaseSecret, uleb128 } from "@/discord/voice/dave"
import {
  decryptWithLabel,
  deriveKeyPair,
  deriveSecret,
  deriveTreeSecret,
  encryptWithLabel,
  expandWithLabel,
  generateKeyPair,
  hash,
  mac,
  publicKey,
  refHash,
  sealAead,
  signWithLabel,
  verifyWithLabel,
} from "@/discord/voice/dave/crypto"
import {
  add,
  createMember,
  createPath,
  Group,
  groupContext,
  keySchedule,
  left,
  type Member,
  mergePath,
  parent,
  parseCommit,
  parseLeaf,
  parseMessage,
  parseTree,
  remove,
  right,
  serializeTree,
  sibling,
  treeHash,
} from "@/discord/voice/dave/mls"
import { cat, hex, Reader, u8, u16, u32, u64, vec } from "@/discord/voice/dave/tls"
import { reply, start, waitFor } from "@/test/harness"

const vectors = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "mls-vectors.json"), "utf8"))
const b = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "hex"))
const h = (x: Uint8Array) => hex(x)
const frames = [0, 1, 2].map((i) => Buffer.from([0xf8, i, 0xaa, 0xbb]))
const page = (packets: Uint8Array[]) => {
  const header = Buffer.alloc(27)
  header.write("OggS", 0)
  header[26] = packets.length
  return Buffer.concat([header, Buffer.from(packets.map((p) => p.length)), ...packets])
}
const oggFile = Buffer.concat([
  page([Buffer.concat([Buffer.from("OpusHead"), Buffer.alloc(11)])]),
  page([Buffer.from("OpusTags\0\0\0\0\0\0\0\0")]),
  page(frames),
])

describe("tls", () => {
  test("variable-size vector headers (RFC 9420 vectors)", () => {
    for (const v of vectors.deserialization) expect(new Reader(b(v.vlbytes_header)).varint()).toBe(v.length)
    for (const n of [0, 63, 64, 16383, 16384, 2 ** 30 - 1])
      expect(new Reader(vec(new Uint8Array(n))).vec().length).toBe(n)
    expect(() => new Reader(b("4001")).varint()).toThrow("non-minimal")
    expect(() => new Reader(b("c0")).varint()).toThrow()
  })

  test("structs round-trip", () => {
    const data = cat(
      u8(7),
      u16(513),
      u64(2n ** 63n + 5n),
      vec("hi"),
      vec(cat(vec("a"), vec("bc"))),
      u8(1),
      vec("x"),
      u8(0),
    )
    const r = new Reader(data)
    expect([r.u8(), r.u16(), r.u64()]).toEqual([7, 513, 2n ** 63n + 5n])
    expect(Buffer.from(r.vec()).toString()).toBe("hi")
    expect(r.list((r) => Buffer.from(r.vec()).toString())).toEqual(["a", "bc"])
    expect(r.optional((r) => r.vec().length)).toBe(1)
    expect(r.optional((r) => r.vec().length)).toBeUndefined()
    expect(r.done).toBe(true)
    expect(() => r.u8()).toThrow("truncated")
  })
})

describe("mls vectors (cipher suite 2)", () => {
  test("tree math", () => {
    for (const v of vectors["tree-math"])
      for (let x = 0; x < v.n_nodes; x++) {
        if (v.left[x] !== null) expect(left(x)).toBe(v.left[x])
        if (v.right[x] !== null) expect(right(x)).toBe(v.right[x])
        if (v.parent[x] !== null) expect(parent(x)).toBe(v.parent[x])
        if (v.sibling[x] !== null) expect(sibling(x)).toBe(v.sibling[x])
      }
  })

  test("crypto basics", () => {
    const [v] = vectors["crypto-basics"]
    expect(h(refHash(v.ref_hash.label, b(v.ref_hash.value)))).toBe(v.ref_hash.out)
    const e = v.expand_with_label
    expect(h(expandWithLabel(b(e.secret), e.label, b(e.context), e.length))).toBe(e.out)
    expect(h(deriveSecret(b(v.derive_secret.secret), v.derive_secret.label))).toBe(v.derive_secret.out)
    const t = v.derive_tree_secret
    expect(h(deriveTreeSecret(b(t.secret), t.label, t.generation, t.length))).toBe(t.out)
    const s = v.sign_with_label
    expect(h(publicKey(b(s.priv)))).toBe(s.pub)
    expect(verifyWithLabel(b(s.pub), s.label, b(s.content), b(s.signature))).toBe(true)
    expect(verifyWithLabel(b(s.pub), s.label, b(s.content), signWithLabel(b(s.priv), s.label, b(s.content)))).toBe(true)
    expect(verifyWithLabel(b(s.pub), "other", b(s.content), b(s.signature))).toBe(false)
    const c = v.encrypt_with_label
    expect(h(decryptWithLabel(b(c.priv), c.label, b(c.context), b(c.kem_output), b(c.ciphertext)))).toBe(c.plaintext)
    const sealed = encryptWithLabel(b(c.pub), c.label, b(c.context), b(c.plaintext))
    expect(h(decryptWithLabel(b(c.priv), c.label, b(c.context), sealed.kem, sealed.ciphertext))).toBe(c.plaintext)
  })

  test("key schedule and exporter", () => {
    const [v] = vectors["key-schedule"]
    let init = b(v.initial_init_secret)
    v.epochs.forEach((e: typeof v.epochs, i: number) => {
      const context = groupContext(b(v.group_id), BigInt(i), b(e.tree_hash), b(e.confirmed_transcript_hash), u8(0))
      expect(h(context)).toBe(e.group_context)
      const joiner = expandWithLabel(mac(init, b(e.commit_secret)), "joiner", context, 32)
      expect(h(joiner)).toBe(e.joiner_secret)
      const s = keySchedule(joiner, context, b(e.psk_secret))
      const d = (label: string) => h(deriveSecret(s.epoch, label))
      expect(h(s.welcome)).toBe(e.welcome_secret)
      expect(h(s.init)).toBe(e.init_secret)
      expect(d("sender data")).toBe(e.sender_data_secret)
      expect(d("encryption")).toBe(e.encryption_secret)
      expect(h(s.exporter)).toBe(e.exporter_secret)
      expect(h(s.authenticator)).toBe(e.epoch_authenticator)
      expect(d("external")).toBe(e.external_secret)
      expect(h(s.confirm)).toBe(e.confirmation_key)
      expect(h(s.membership)).toBe(e.membership_key)
      expect(d("resumption")).toBe(e.resumption_psk)
      expect(h(deriveKeyPair(deriveSecret(s.epoch, "external")).pub)).toBe(e.external_pub)
      const x = e.exporter
      const exported = expandWithLabel(deriveSecret(s.exporter, x.label), "exported", hash(b(x.context)), x.length)
      expect(h(exported)).toBe(x.secret)
      init = s.init
    })
  })

  test("secret tree hash ratchet", () => {
    for (const v of vectors["secret-tree"]) {
      const n = v.leaves.length
      v.leaves.forEach((gens: typeof v.leaves, l: number) => {
        let secret = b(v.encryption_secret)
        for (let x = n - 1; x !== 2 * l; ) {
          const next = 2 * l < x ? left(x) : right(x)
          secret = expandWithLabel(secret, "tree", Buffer.from(next < x ? "left" : "right"), 32)
          x = next
        }
        const app = deriveSecret(secret, "application")
        for (const g of gens) {
          let s = app
          for (let i = 0; i < g.generation; i++) s = deriveTreeSecret(s, "secret", i, 32)
          expect(h(deriveTreeSecret(s, "key", g.generation, 16))).toBe(g.application_key)
          expect(h(deriveTreeSecret(s, "nonce", g.generation, 12))).toBe(g.application_nonce)
        }
      })
    }
  })

  test("transcript hashes", () => {
    const [v] = vectors["transcript-hashes"]
    const r = new Reader(b(v.authenticated_content))
    r.u16()
    r.vec()
    r.u64()
    r.u8()
    r.u32()
    r.vec()
    r.u8()
    parseCommit(r)
    r.vec()
    const input = r.since(0)
    const tag = r.vec()
    const confirmed = hash(b(v.interim_transcript_hash_before), input)
    expect(h(confirmed)).toBe(v.confirmed_transcript_hash_after)
    expect(h(mac(b(v.confirmation_key), confirmed))).toBe(h(tag))
    expect(h(hash(confirmed, vec(tag)))).toBe(v.interim_transcript_hash_after)
  })

  const member = (v: {
    key_package: string
    signature_priv: string
    encryption_priv: string
    init_priv: string
  }): Member => {
    const kp = new Reader(b(v.key_package))
    kp.u16()
    kp.u16()
    const start = kp.pos
    kp.u16()
    kp.u16()
    const init = kp.vec()
    const leafStart = kp.pos
    kp.vec()
    kp.vec()
    kp.u16()
    kp.vec()
    for (let i = 0; i < 5; i++) kp.vec()
    kp.u8()
    kp.bytes(16)
    kp.vec()
    kp.vec()
    const leaf = kp.since(leafStart)
    kp.vec()
    kp.vec()
    const keyPair = (priv: string) => ({ priv: b(priv), pub: publicKey(b(priv)) })
    expect(h(publicKey(b(v.init_priv)))).toBe(h(init))
    return {
      sig: keyPair(v.signature_priv),
      enc: keyPair(v.encryption_priv),
      init: keyPair(v.init_priv),
      leaf,
      keyPackage: kp.since(start),
    }
  }

  const welcome = (data: string) => b(data).subarray(4)

  test("passive client: join by welcome and follow commits", () => {
    let joined = 0
    let commits = 0
    let skipped = 0
    for (const v of vectors["passive-client-welcome"].concat(vectors["passive-client-handling-commit"])) {
      const psks = new Map<string, Uint8Array>(v.external_psks.map((p: typeof v) => [p.psk_id, b(p.psk)]))
      const group = new Group(member(v), welcome(v.welcome), v.ratchet_tree ? b(v.ratchet_tree) : undefined, psks)
      expect(h(group.authenticator)).toBe(v.initial_epoch_authenticator)
      joined++
      try {
        for (const e of v.epochs) {
          for (const p of e.proposals) {
            const { ref, proposal } = group.proposal(new Reader(b(p)))
            group.proposals.set(hex(ref), proposal)
          }
          group.commit(b(e.commit))
          expect(h(group.authenticator)).toBe(e.epoch_authenticator)
          commits++
        }
      } catch (e) {
        expect(String(e)).toMatch(/unsupported MLS proposal type [247]/)
        skipped++
      }
    }
    expect({ joined, commits, skipped }).toEqual({ joined: 21, commits: 17, skipped: 9 })
  })

  test("treekem: decrypt update paths, tree and parent hashes", () => {
    for (const v of vectors.treekem) {
      const tree = parseTree(b(v.ratchet_tree))
      for (const up of v.update_paths) {
        const path = parseCommit(new Reader(cat(u8(0), u8(1), b(up.update_path)))).path
        if (!path) throw new Error("no path")
        let after: string | undefined
        for (const leaf of v.leaves_private) {
          if (leaf.index === up.sender) continue
          const nodes = [...tree]
          const privs = new Map<number, Uint8Array>([[2 * leaf.index, b(leaf.encryption_priv)]])
          for (const p of leaf.path_secrets)
            privs.set(p.node, deriveKeyPair(deriveSecret(b(p.path_secret), "node")).priv)
          const secret = mergePath(nodes, privs, 2 * leaf.index, 2 * up.sender, path, [], (th) =>
            groupContext(b(v.group_id), BigInt(v.epoch), th, b(v.confirmed_transcript_hash), u8(0)),
          )
          expect(h(secret)).toBe(up.commit_secret)
          after = h(treeHash(nodes))
        }
        expect(after).toBe(up.tree_hash_after)
      }
    }
  })

  test("treekem: new update paths decrypt for every other leaf", () => {
    for (const v of vectors.treekem) {
      const tree = parseTree(b(v.ratchet_tree))
      const context = (th: Uint8Array) =>
        groupContext(b(v.group_id), BigInt(v.epoch), th, b(v.confirmed_transcript_hash), u8(0))
      for (const sender of v.leaves_private) {
        const nodes = [...tree]
        const made = createPath(
          nodes,
          new Map(),
          2 * sender.index,
          (tbs) => signWithLabel(b(sender.signature_priv), "LeafNodeTBS", tbs),
          [],
          context,
        )
        const path = parseCommit(new Reader(cat(u8(0), u8(1), made.path))).path
        if (!path) throw new Error("no path")
        for (const leaf of v.leaves_private) {
          if (leaf === sender) continue
          const theirs = [...tree]
          const privs = new Map<number, Uint8Array>([[2 * leaf.index, b(leaf.encryption_priv)]])
          for (const p of leaf.path_secrets)
            privs.set(p.node, deriveKeyPair(deriveSecret(b(p.path_secret), "node")).priv)
          const secret = mergePath(theirs, privs, 2 * leaf.index, 2 * sender.index, path, [], context)
          expect(h(secret)).toBe(h(made.commitSecret))
          expect(h(treeHash(theirs))).toBe(h(treeHash(nodes)))
        }
      }
    }
  })

  test("tree operations: add and remove, serialized trees (cipher suite 1 trees)", () => {
    for (const v of vectors["tree-operations"]) {
      const nodes = parseTree(b(v.tree_before))
      expect(h(treeHash(nodes))).toBe(v.tree_hash_before)
      const r = new Reader(b(v.proposal))
      if (r.u16() === 3) remove(nodes, r.u32())
      else {
        r.bytes(4)
        r.vec()
        add(nodes, parseLeaf(r))
      }
      expect(h(serializeTree(nodes))).toBe(v.tree_after)
      expect(h(treeHash(nodes))).toBe(v.tree_hash_after)
    }
  })
})

const keyPackageLeaf = (kp: Uint8Array) => {
  const r = new Reader(kp)
  r.u16()
  r.u16()
  const init = r.vec()
  const start = r.pos
  r.vec()
  r.vec()
  r.u16()
  r.vec()
  for (let i = 0; i < 5; i++) r.vec()
  r.u8()
  r.bytes(16)
  r.vec()
  r.vec()
  return { init, leaf: r.since(start), enc: new Reader(r.since(start)).vec() }
}

const daveOpen = (key: Uint8Array, frame: Uint8Array) => {
  expect([...frame.subarray(-2)]).toEqual([0xfa, 0xfa])
  const size = frame[frame.length - 3] as number
  const body = frame.subarray(0, frame.length - size)
  const tag = frame.subarray(frame.length - size, frame.length - size + 8)
  let nonce = 0
  frame.subarray(frame.length - size + 8, frame.length - 3).forEach((x, i) => {
    nonce += (x & 0x7f) * 2 ** (7 * i)
  })
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, nonce, true)
  const d = createDecipheriv("aes-128-gcm", key, iv, { authTagLength: 8 })
  d.setAuthTag(tag)
  return { nonce, data: Buffer.concat([d.update(body), d.final()]) }
}

describe("dave frames", () => {
  test("ULEB128", () => {
    expect([...uleb128(0)]).toEqual([0])
    expect([...uleb128(127)]).toEqual([127])
    expect([...uleb128(128)]).toEqual([0x80, 1])
    expect([...uleb128(2 ** 32 - 1)]).toEqual([0xff, 0xff, 0xff, 0xff, 0x0f])
  })

  test("AES-128-GCM frame with truncated tag, nonce, size and magic marker", () => {
    const key = new Uint8Array(16).fill(3)
    const opus = Buffer.from([0xf8, 1, 2, 3, 4])
    const frame = encryptFrame(key, 300, opus)
    expect(frame.length).toBe(opus.length + 8 + 2 + 1 + 2)
    expect(frame[frame.length - 3]).toBe(13)
    expect(daveOpen(key, frame)).toEqual({ nonce: 300, data: opus })
    frame[0] = (frame[0] as number) ^ 1
    expect(() => daveOpen(key, frame)).toThrow()
  })
})

const externalProposal = (external: { priv: Uint8Array }, epoch: bigint, proposal: Uint8Array, groupId = u64(500n)) => {
  const content = cat(vec(groupId), u64(epoch), u8(2), u32(0), vec(new Uint8Array(0)), u8(2), proposal)
  const auth = vec(signWithLabel(external.priv, "FramedContentTBS", cat(u16(1), u16(1), content)))
  return {
    message: cat(u16(1), u16(1), content, auth),
    ref: refHash("MLS 1.0 Proposal Reference", cat(u16(1), content, auth)),
  }
}

const splitCommitWelcome = (data: Uint8Array) => {
  const r = new Reader(data)
  parseMessage(r)
  return { commit: data.subarray(0, r.pos), welcome: r.done ? undefined : data.subarray(r.pos) }
}

const peer = (userId: string, external: { priv: Uint8Array; pub: Uint8Array }) => {
  const me = createMember(userId)
  const externalSender = cat(vec(external.pub), u16(1), vec("voice"))
  const ext = vec(cat(u16(5), vec(vec(externalSender))))
  const groupId = u64(500n)
  const state = {
    epoch: 1n,
    nodes: [] as ReturnType<typeof parseTree>,
    cth: new Uint8Array(32).fill(7),
    interim: new Uint8Array(0),
    secrets: keySchedule(new Uint8Array(32), new Uint8Array(0)),
  }
  const context = () => groupContext(groupId, state.epoch, treeHash(state.nodes), state.cth, ext)
  const leafNode = (raw: Uint8Array) =>
    parseTree(cat(vec(cat(u8(1), u8(1), raw))))[0] as NonNullable<(typeof state.nodes)[0]>
  const sealCommit = (body: Uint8Array, nodes: typeof state.nodes, commitSecret: Uint8Array) => {
    const content = cat(vec(groupId), u64(state.epoch), u8(1), u32(0), vec(new Uint8Array(0)), u8(3), body)
    const signature = signWithLabel(me.sig.priv, "FramedContentTBS", cat(u16(1), u16(1), content, context()))
    const cth = hash(state.interim, cat(u16(1), content, vec(signature)))
    const old = { context: context(), secrets: state.secrets }
    state.nodes = nodes
    state.epoch++
    state.cth = cth
    const joiner = expandWithLabel(mac(old.secrets.init, commitSecret), "joiner", context(), 32)
    state.secrets = keySchedule(joiner, context())
    const tag = mac(state.secrets.confirm, cth)
    state.interim = hash(cth, vec(tag))
    const auth = cat(vec(signature), vec(tag))
    const membership = mac(old.secrets.membership, cat(u16(1), u16(1), content, old.context, auth))
    return cat(u16(1), u16(1), content, auth, vec(membership))
  }
  return {
    externalSender,
    sender: (userId: string) =>
      expandWithLabel(
        deriveSecret(state.secrets.exporter, "Discord Secure Frames v0"),
        "exported",
        hash(u64(BigInt(userId)).reverse()),
        16,
      ),
    get authenticator() {
      return state.secrets.authenticator
    },
    welcome(keyPackage: Uint8Array) {
      const bot = keyPackageLeaf(keyPackage)
      state.nodes = [leafNode(me.leaf), undefined, leafNode(bot.leaf)]
      const joiner = new Uint8Array(32).fill(9)
      state.secrets = keySchedule(joiner, context())
      const tag = mac(state.secrets.confirm, state.cth)
      state.interim = hash(state.cth, vec(tag))
      const tree = vec(cat(u8(1), u8(1), me.leaf, u8(0), u8(1), u8(1), bot.leaf))
      const tbs = cat(context(), vec(cat(u16(2), vec(tree))), vec(tag), u32(0))
      const info = cat(tbs, vec(signWithLabel(me.sig.priv, "GroupInfoTBS", tbs)))
      const key = expandWithLabel(state.secrets.welcome, "key", new Uint8Array(0), 16)
      const nonce = expandWithLabel(state.secrets.welcome, "nonce", new Uint8Array(0), 12)
      const encrypted = sealAead(key, nonce, info)
      const secrets = encryptWithLabel(bot.init, "Welcome", encrypted, cat(vec(joiner), u8(0), vec(new Uint8Array(0))))
      const ref = refHash("MLS 1.0 KeyPackage Reference", keyPackage)
      return cat(u16(2), vec(cat(vec(ref), vec(secrets.kem), vec(secrets.ciphertext))), vec(encrypted))
    },
    propose: (proposal: Uint8Array) => externalProposal(external, state.epoch, proposal),
    commitAdd(ref: Uint8Array, keyPackage: Uint8Array) {
      const nodes = [...state.nodes, undefined, leafNode(keyPackageLeaf(keyPackage).leaf), undefined, undefined]
      return sealCommit(cat(vec(cat(u8(2), vec(ref))), u8(0)), nodes, new Uint8Array(32))
    },
    commitRemove(ref: Uint8Array) {
      const nodes = state.nodes.slice(0, 3)
      const pathSecret = new Uint8Array(32).fill(5)
      const node = deriveKeyPair(deriveSecret(pathSecret, "node"))
      const parentHash = hash(vec(node.pub), vec(new Uint8Array(0)), vec(treeHash(nodes, 2)))
      const enc = deriveKeyPair(new Uint8Array(32).fill(6))
      const caps = cat(vec(u16(1)), vec(u16(2)), vec(new Uint8Array(0)), vec(new Uint8Array(0)), vec(u16(1)))
      const leafTbs = cat(
        vec(enc.pub),
        vec(me.sig.pub),
        u16(1),
        vec(u64(BigInt(userId))),
        caps,
        u8(3),
        vec(parentHash),
        vec(new Uint8Array(0)),
      )
      const leaf = cat(leafTbs, vec(signWithLabel(me.sig.priv, "LeafNodeTBS", cat(leafTbs, vec(groupId), u32(0)))))
      nodes[0] = leafNode(leaf)
      nodes[1] = { kind: 2, enc: node.pub, parentHash: new Uint8Array(0), unmerged: [] }
      const provisional = groupContext(groupId, state.epoch + 1n, treeHash(nodes), state.cth, ext)
      const bot = (nodes[2] as { enc: Uint8Array }).enc
      const sealed = encryptWithLabel(bot, "UpdatePathNode", provisional, pathSecret)
      const path = cat(leaf, vec(cat(vec(node.pub), vec(cat(vec(sealed.kem), vec(sealed.ciphertext))))))
      return sealCommit(cat(vec(cat(u8(2), vec(ref))), u8(1), path), nodes, deriveSecret(pathSecret, "path"))
    },
  }
}

const fakeDaveVoice = async (welcome = true) => {
  const key = Array.from({ length: 32 }, (_, i) => i)
  const external = generateKeyPair()
  const alice = peer("2", external)
  const received: { op: number; d: Record<string, unknown> }[] = []
  const binary: { op: number; data: Uint8Array }[] = []
  const rtp: Buffer[] = []
  let seq = 0
  let socket: { send: (data: string | Uint8Array) => void } | undefined
  const send = (op: number, d: unknown) => socket?.send(JSON.stringify({ op, d, seq: ++seq }))
  const sendBinary = (op: number, data: Uint8Array) => socket?.send(cat(u16(++seq), u8(op), data))
  const udp = createSocket("udp4")
  udp.on("message", (msg, rinfo) => {
    if (msg.length !== 74) return void rtp.push(msg)
    const res = Buffer.alloc(74)
    res.writeUInt16BE(2, 0)
    res.write(rinfo.address, 8)
    res.writeUInt16BE(rinfo.port, 72)
    udp.send(res, rinfo.port, rinfo.address)
  })
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r))
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      message(ws, raw) {
        socket = ws
        if (typeof raw !== "string") {
          const data = new Uint8Array(raw)
          binary.push({ op: data[0] as number, data: data.subarray(1) })
          if (welcome && data[0] === 26 && binary.length === 1)
            sendBinary(30, cat(u16(5), alice.welcome(data.subarray(1))))
          return
        }
        const p = JSON.parse(raw)
        received.push(p)
        if (p.op === 0) {
          send(8, { heartbeat_interval: 30_000 })
          send(2, { ssrc: 42, ip: "127.0.0.1", port: udp.address().port, modes: ["aead_aes256_gcm_rtpsize"] })
        }
        if (p.op === 1) {
          send(4, { mode: p.d.data.mode, secret_key: key, dave_protocol_version: 1 })
          send(11, { user_ids: ["2"] })
          sendBinary(25, alice.externalSender)
        }
        if (p.op === 23) send(22, { transition_id: p.d.transition_id })
      },
    },
  })
  return {
    key: new Uint8Array(key),
    external,
    alice,
    received,
    binary,
    rtp,
    send,
    sendBinary,
    endpoint: `ws://localhost:${server.port}`,
    stop: () => {
      server.stop(true)
      udp.close()
    },
  }
}

const transportOpen = (key: Uint8Array, packet: Buffer) => {
  const nonce = Buffer.alloc(12)
  packet.copy(nonce, 0, packet.length - 4)
  const d = createDecipheriv("aes-256-gcm", key, nonce)
  d.setAAD(packet.subarray(0, 12))
  d.setAuthTag(packet.subarray(packet.length - 20, packet.length - 4))
  return Buffer.concat([d.update(packet.subarray(12, packet.length - 20)), d.final()])
}

describe("dave voice flow", () => {
  test("joins the MLS group by welcome, encrypts frames, follows add and remove commits", async () => {
    const voice = await fakeDaveVoice()
    const file = join(mkdtempSync(join(tmpdir(), "dave-")), "a.ogg")
    writeFileSync(file, oggFile)
    try {
      const { discord, errors } = await start(
        [
          { name: "join", code: "$joinVC[500]joined" },
          { name: "play", code: `$playAudio[${file.replaceAll("\\", "/")}]ok` },
        ],
        { allowUnsafe: true },
      )
      const joined = reply(discord, "!join")
      await waitFor(() => discord.received.some((p) => p.op === 4))
      discord.dispatch("VOICE_STATE_UPDATE", { guild_id: "400", channel_id: "500", user_id: "1", session_id: "vs" })
      discord.dispatch("VOICE_SERVER_UPDATE", { guild_id: "400", token: "vt", endpoint: voice.endpoint })
      expect((await joined)?.content).toBe("joined")
      expect(voice.received[0]?.d.max_dave_protocol_version).toBe(1)
      await waitFor(() => voice.received.some((p) => p.op === 23))
      expect(voice.received.find((p) => p.op === 23)?.d).toEqual({ transition_id: 5 })
      expect(voice.binary[0]?.op).toBe(26)

      const played = async () => {
        await new Promise((r) => setTimeout(r, 50))
        const before = voice.rtp.length
        await reply(discord, "!play")
        await waitFor(() => voice.rtp.length === before + 8)
        const out = voice.rtp.slice(before).map((p) => transportOpen(voice.key, p))
        expect(out.slice(3)).toEqual(Array(5).fill(Buffer.from([0xf8, 0xff, 0xfe])))
        return out.slice(0, 3)
      }
      const epoch1 = deriveTreeSecret(voice.alice.sender("1"), "key", 0, 16)
      expect((await played()).map((f) => daveOpen(epoch1, f))).toEqual(
        frames.map((data, i) => ({ nonce: i + 1, data })),
      )

      const carol = createMember("3")
      voice.send(11, { user_ids: ["3"] })
      const add = voice.alice.propose(cat(u16(1), carol.keyPackage))
      voice.sendBinary(27, cat(u8(0), vec(add.message)))
      voice.sendBinary(29, cat(u16(6), voice.alice.commitAdd(add.ref, carol.keyPackage)))
      await waitFor(() => voice.received.some((p) => p.op === 23 && p.d.transition_id === 6))
      const remove = voice.alice.propose(cat(u16(3), u32(2)))
      voice.sendBinary(27, cat(u8(0), vec(remove.message)))
      voice.sendBinary(29, cat(u16(7), voice.alice.commitRemove(remove.ref)))
      await waitFor(() => voice.received.some((p) => p.op === 23 && p.d.transition_id === 7))
      expect(voice.binary.map((m) => m.op)).toEqual([26, 28, 28])
      const epoch3 = deriveTreeSecret(voice.alice.sender("1"), "key", 0, 16)
      expect((await played()).map((f) => daveOpen(epoch3, f))).toEqual(
        frames.map((data, i) => ({ nonce: i + 1, data })),
      )
      expect(errors).toEqual([])

      voice.sendBinary(29, cat(u16(8), Buffer.from("garbage")))
      await waitFor(() => voice.received.some((p) => p.op === 31))
      expect(voice.received.find((p) => p.op === 31)?.d).toEqual({ transition_id: 8 })
      const keyPackages = () => voice.binary.filter((m) => m.op === 26).length
      await waitFor(() => keyPackages() === 2)
      expect(errors.length).toBe(1)

      voice.send(24, { epoch: 1, protocol_version: 1 })
      await waitFor(() => keyPackages() === 3)
      voice.send(21, { transition_id: 0, protocol_version: 0 })
      expect(await played()).toEqual(frames)
    } finally {
      voice.stop()
    }
  })
})

describe("dave commits", () => {
  const external = generateKeyPair()
  const externalSender = cat(vec(external.pub), u16(1), vec("voice"))
  const deliver = (groups: Group[], epoch: bigint, proposals: Uint8Array[]) => {
    const messages = proposals.map((p) => externalProposal(external, epoch, p).message)
    for (const g of groups)
      for (const m of messages) {
        const p = g.proposal(new Reader(m))
        g.proposals.set(hex(p.ref), p.proposal)
      }
  }
  const agree = (groups: Group[]) => {
    const [first, ...rest] = groups.map((g) => [h(g.authenticator), h(senderBaseSecret(g, "1")), g.epoch])
    for (const x of rest) expect(x).toEqual(first as (string | bigint)[])
  }

  test("a sole member creates the group, commits adds and removes, joiners and followers agree", () => {
    const [bot, carol, dave, erin, frank] = ["1", "3", "4", "5", "6"].map(createMember) as [
      Member,
      Member,
      Member,
      Member,
      Member,
    ]
    const add = (m: Member) => cat(u16(1), m.keyPackage)
    const me = new Group(bot, { groupId: u64(500n), externalSender })
    expect(me.epoch).toBe(0n)

    deliver([me], 0n, [add(carol)])
    const first = me.prepareCommit()
    expect(parseMessage(new Reader(first.commit)).commit?.path).toBeUndefined()
    expect(() => new Group(bot, { groupId: u64(500n), externalSender }).commit(first.commit)).toThrow(
      "unexpected commit before welcome",
    )
    expect(me.commit(first.commit)).toBe(true)
    const c = new Group(carol, first.welcome as Uint8Array)
    expect(c.externalSenders.map(h)).toEqual([h(externalSender)])
    expect(c.identities).toEqual(["1", "3"])
    agree([me, c])

    deliver([me, c], 1n, [add(dave), add(erin)])
    me.prepareCommit()
    const second = c.prepareCommit()
    expect(me.commit(second.commit)).toBe(true)
    expect(me.outbound).toEqual([])
    expect(c.commit(second.commit)).toBe(true)
    const d = new Group(dave, second.welcome as Uint8Array)
    const e = new Group(erin, second.welcome as Uint8Array)
    agree([me, c, d, e])

    deliver([me, c, d, e], 2n, [cat(u16(3), u32(1)), add(frank)])
    const third = me.prepareCommit()
    expect(parseMessage(new Reader(third.commit)).commit?.path).toBeDefined()
    expect(me.commit(third.commit)).toBe(true)
    expect(c.commit(third.commit)).toBe(false)
    expect(d.commit(third.commit)).toBe(true)
    expect(e.commit(third.commit)).toBe(true)
    const f = new Group(frank, third.welcome as Uint8Array)
    expect(f.identities).toEqual(["1", "6", "4", "5"])
    agree([me, d, e, f])

    deliver([me, d, e, f], 3n, [cat(u16(3), u32(2))])
    const fourth = e.prepareCommit()
    expect(fourth.welcome).toBeUndefined()
    for (const g of [me, e, f]) expect(g.commit(fourth.commit)).toBe(true)
    agree([me, e, f])
  })

  test("the bot alone commits a user's add, applies it on announce and encrypts with the new epoch", async () => {
    const voice = await fakeDaveVoice(false)
    const file = join(mkdtempSync(join(tmpdir(), "dave-")), "a.ogg")
    writeFileSync(file, oggFile)
    try {
      const { discord, errors } = await start(
        [
          { name: "join", code: "$joinVC[500]joined" },
          { name: "play", code: `$playAudio[${file.replaceAll("\\", "/")}]ok` },
        ],
        { allowUnsafe: true },
      )
      const joined = reply(discord, "!join")
      await waitFor(() => discord.received.some((p) => p.op === 4))
      discord.dispatch("VOICE_STATE_UPDATE", { guild_id: "400", channel_id: "500", user_id: "1", session_id: "vs" })
      discord.dispatch("VOICE_SERVER_UPDATE", { guild_id: "400", token: "vt", endpoint: voice.endpoint })
      expect((await joined)?.content).toBe("joined")
      await waitFor(() => voice.binary.some((m) => m.op === 26))
      await new Promise((r) => setTimeout(r, 50))

      const carol = createMember("3")
      voice.send(11, { user_ids: ["3"] })
      voice.sendBinary(27, cat(u8(0), vec(externalProposal(voice.external, 0n, cat(u16(1), carol.keyPackage)).message)))
      await waitFor(() => voice.binary.some((m) => m.op === 28))
      const { commit, welcome } = splitCommitWelcome(voice.binary.find((m) => m.op === 28)?.data as Uint8Array)
      const group = new Group(carol, welcome as Uint8Array)
      voice.sendBinary(29, cat(u16(9), commit))
      await waitFor(() => voice.received.some((p) => p.op === 23 && p.d.transition_id === 9))
      await new Promise((r) => setTimeout(r, 50))

      const before = voice.rtp.length
      await reply(discord, "!play")
      await waitFor(() => voice.rtp.length === before + 8)
      const out = voice.rtp.slice(before, before + 3).map((p) => transportOpen(voice.key, p))
      const key = deriveTreeSecret(senderBaseSecret(group, "1"), "key", 0, 16)
      expect(out.map((f) => daveOpen(key, f))).toEqual(frames.map((data, i) => ({ nonce: i + 1, data })))
      expect(errors).toEqual([])
    } finally {
      voice.stop()
    }
  })
})

describe("dave transitions", () => {
  const session = () => {
    const external = generateKeyPair()
    const alice = peer("2", external)
    const sent: { op: number; d: Record<string, number> }[] = []
    const binary: { op: number; data: Uint8Array }[] = []
    const errors: unknown[] = []
    const dave = new DaveSession(
      "1",
      "500",
      (op, d) => sent.push({ op, d: d as Record<string, number> }),
      (op, data) => binary.push({ op, data }),
      (e) => errors.push(e),
    )
    dave.onJson(4, { dave_protocol_version: 1 })
    dave.onJson(11, { user_ids: ["2", "3"] })
    dave.onBinary(25, alice.externalSender)
    const keyPackages = () => binary.filter((m) => m.op === 26).map((m) => m.data)
    return { external, alice, sent, binary, errors, dave, keyPackages }
  }
  const frame = Buffer.from([0xf8, 1, 2])
  const opens = (dave: DaveSession, base: Uint8Array) =>
    daveOpen(deriveTreeSecret(base, "key", 0, 16), dave.encrypt(frame)).data

  test("overlapping transitions each execute with the keys of their own epoch", () => {
    const { alice, sent, dave, errors, keyPackages } = session()
    dave.onBinary(30, cat(u16(5), alice.welcome(keyPackages()[0] as Uint8Array)))
    const epoch1 = alice.sender("1")
    const carol = createMember("3")
    const add = alice.propose(cat(u16(1), carol.keyPackage))
    dave.onBinary(27, cat(u8(0), vec(add.message)))
    dave.onBinary(29, cat(u16(6), alice.commitAdd(add.ref, carol.keyPackage)))
    const epoch2 = alice.sender("1")
    expect(sent.map((p) => p.d.transition_id)).toEqual([5, 6])
    dave.onJson(22, { transition_id: 5 })
    expect(opens(dave, epoch1)).toEqual(frame)
    dave.onJson(22, { transition_id: 6 })
    expect(opens(dave, epoch2)).toEqual(frame)
    expect(errors).toEqual([])
  })

  test("a pending member ignores another member's commit and joins by the welcome that follows", () => {
    const { external, alice, sent, binary, dave, errors, keyPackages } = session()
    const add = externalProposal(external, 0n, cat(u16(1), createMember("3").keyPackage))
    dave.onBinary(27, cat(u8(0), vec(add.message)))
    expect(binary.at(-1)?.op).toBe(28)
    const other = new Group(createMember("2"), { groupId: u64(500n), externalSender: alice.externalSender })
    const p = other.proposal(new Reader(add.message))
    other.proposals.set(hex(p.ref), p.proposal)
    dave.onBinary(29, cat(u16(7), other.prepareCommit().commit))
    dave.onBinary(30, cat(u16(7), alice.welcome(keyPackages()[0] as Uint8Array)))
    expect(sent).toEqual([{ op: 23, d: { transition_id: 7 } }])
    expect(keyPackages().length).toBe(1)
    expect(errors).toEqual([])
  })

  test("after op 31, stale welcomes do not send op 31 again or replace the new key package", () => {
    const { alice, sent, dave, errors, keyPackages } = session()
    const stale = alice.welcome(keyPackages()[0] as Uint8Array)
    dave.onBinary(30, cat(u16(5), alice.welcome(keyPackages()[0] as Uint8Array)))
    dave.onBinary(29, cat(u16(9), Buffer.from("garbage")))
    dave.onBinary(30, cat(u16(9), stale))
    dave.onBinary(30, cat(u16(9), stale))
    expect(sent).toEqual([
      { op: 23, d: { transition_id: 5 } },
      { op: 31, d: { transition_id: 9 } },
    ])
    expect(keyPackages().length).toBe(2)
    expect(errors.length).toBe(1)
    dave.onBinary(30, cat(u16(10), alice.welcome(keyPackages()[1] as Uint8Array)))
    expect(sent.at(-1)).toEqual({ op: 23, d: { transition_id: 10 } })
  })
})
