import { randomBytes } from "node:crypto"
import {
  decryptWithLabel,
  deriveKeyPair,
  deriveSecret,
  encryptWithLabel,
  expandWithLabel,
  extract,
  generateKeyPair,
  hash,
  type KeyPair,
  mac,
  NH,
  openAead,
  refHash,
  sealAead,
  signWithLabel,
  verifyWithLabel,
} from "@/discord/voice/dave/crypto"
import { cat, equal, hex, Reader, u8, u16, u32, u64, unhex, vec } from "@/discord/voice/dave/tls"

const EMPTY = new Uint8Array(0)
const ZERO = new Uint8Array(NH)

export interface Leaf {
  kind: 1
  raw: Uint8Array
  enc: Uint8Array
  sig: Uint8Array
  identity: Uint8Array
  body: Uint8Array
  extensions: Uint8Array
  source: number
  parentHash?: Uint8Array
  tbs: Uint8Array
  signature: Uint8Array
}

export interface Parent {
  kind: 2
  enc: Uint8Array
  parentHash: Uint8Array
  unmerged: number[]
}

type TreeNode = Leaf | Parent | undefined

export type Proposal = { type: 1; leaf: Leaf; init: Uint8Array; keyPackage: Uint8Array } | { type: 3; removed: number }

export const fail = (message: string): never => {
  throw new Error(message)
}

const level = (x: number) => {
  let k = 0
  while ((x >> k) & 1) k++
  return k
}
export const left = (x: number) => x ^ (1 << (level(x) - 1))
export const right = (x: number) => x ^ (3 << (level(x) - 1))
export const parent = (x: number) => {
  const k = level(x)
  return (x | (1 << k)) ^ (((x >> (k + 1)) & 1) << (k + 1))
}
export const sibling = (x: number) => {
  const p = parent(x)
  return x < p ? right(p) : left(p)
}
const root = (nodes: TreeNode[]) => (nodes.length - 1) >> 1
const covers = (s: number, x: number) => Math.abs(x - s) < 1 << level(s)

const directPath = (nodes: TreeNode[], x: number) => {
  const out: number[] = []
  for (let c = x; c !== root(nodes); c = parent(c)) out.push(parent(c))
  return out
}

const resolution = (nodes: TreeNode[], x: number): number[] => {
  const n = nodes[x]
  if (n) return n.kind === 2 ? [x, ...n.unmerged.map((l) => 2 * l)] : [x]
  return x % 2 ? [...resolution(nodes, left(x)), ...resolution(nodes, right(x))] : []
}

const filteredPath = (nodes: TreeNode[], x: number) => {
  const out: { node: number; copath: number }[] = []
  for (let c = x; c !== root(nodes); c = parent(c))
    if (resolution(nodes, sibling(c)).length) out.push({ node: parent(c), copath: sibling(c) })
  return out
}

const parentBytes = (p: Parent) => cat(vec(p.enc), vec(p.parentHash), vec(cat(...p.unmerged.map(u32))))

export const treeHash = (nodes: TreeNode[], x = root(nodes)): Uint8Array => {
  const n = nodes[x]
  if (x % 2 === 0) return hash(u8(1), u32(x / 2), n ? cat(u8(1), (n as Leaf).raw) : u8(0))
  return hash(
    u8(2),
    n ? cat(u8(1), parentBytes(n as Parent)) : u8(0),
    vec(treeHash(nodes, left(x))),
    vec(treeHash(nodes, right(x))),
  )
}

export const parseLeaf = (r: Reader): Leaf => {
  const start = r.pos
  const enc = r.vec()
  const bodyStart = r.pos
  const sig = r.vec()
  if (r.u16() !== 1) fail("only basic MLS credentials are supported")
  const identity = r.vec()
  for (let i = 0; i < 5; i++) r.vec()
  const body = r.since(bodyStart)
  const source = r.u8()
  let parentHash: Uint8Array | undefined
  if (source === 1) r.bytes(16)
  else if (source === 3) parentHash = r.vec()
  else if (source !== 2) fail("invalid leaf node source")
  const extStart = r.pos
  r.vec()
  const extensions = r.since(extStart)
  const tbs = r.since(start)
  const signature = r.vec()
  return { kind: 1, raw: r.since(start), enc, sig, identity, body, extensions, source, parentHash, tbs, signature }
}

const verifyLeaf = (leaf: Leaf, groupId: Uint8Array, index: number) => {
  const context = leaf.source === 1 ? EMPTY : cat(vec(groupId), u32(index))
  if (!verifyWithLabel(leaf.sig, "LeafNodeTBS", cat(leaf.tbs, context), leaf.signature))
    fail("invalid leaf node signature")
}

export const parseTree = (data: Uint8Array): TreeNode[] => {
  const nodes = new Reader(data).list((r) =>
    r.optional((r): Leaf | Parent => {
      const type = r.u8()
      if (type === 1) return parseLeaf(r)
      if (type !== 2) fail("invalid ratchet tree node")
      return { kind: 2, enc: r.vec(), parentHash: r.vec(), unmerged: r.list((r) => r.u32()) }
    }),
  )
  if (!nodes.at(-1)) fail("ratchet tree must end with a non-blank node")
  nodes.forEach((n, i) => {
    if (n && n.kind !== (i % 2 ? 2 : 1)) fail("ratchet tree node in the wrong position")
  })
  let width = 1
  while (width < nodes.length) width = width * 2 + 1
  while (nodes.length < width) nodes.push(undefined)
  return nodes
}

export const serializeTree = (nodes: TreeNode[]) => {
  let end = nodes.length - 1
  while (end > 0 && !nodes[end]) end -= 2
  return vec(
    cat(
      ...nodes
        .slice(0, end + 1)
        .map((n) => (n ? cat(u8(1), u8(n.kind), n.kind === 1 ? n.raw : parentBytes(n)) : u8(0))),
    ),
  )
}

const parseProposal = (r: Reader): Proposal => {
  const type = r.u16()
  if (type === 3) return { type, removed: r.u32() }
  if (type !== 1) fail(`unsupported MLS proposal type ${type}`)
  const start = r.pos
  if (r.u16() !== 1 || r.u16() !== 2) fail("unsupported key package version or cipher suite")
  const init = r.vec()
  const leaf = parseLeaf(r)
  r.vec()
  const tbs = r.since(start)
  if (leaf.source !== 1 || !verifyWithLabel(leaf.sig, "KeyPackageTBS", tbs, r.vec()))
    fail("invalid key package signature")
  verifyLeaf(leaf, EMPTY, 0)
  return { type: 1, leaf, init, keyPackage: r.since(start) }
}

export const parseCommit = (r: Reader) => ({
  proposals: r.list((r) => {
    const type = r.u8()
    if (type === 1) return { proposal: parseProposal(r) }
    if (type !== 2) fail("invalid ProposalOrRef")
    return { ref: r.vec() }
  }),
  path: r.optional((r) => ({
    leaf: parseLeaf(r),
    nodes: r.list((r) => ({ enc: r.vec(), secrets: r.list((r) => ({ kem: r.vec(), ciphertext: r.vec() })) })),
  })),
})

export const parseMessage = (r: Reader) => {
  if (r.u16() !== 1 || r.u16() !== 1) fail("expected an MLS PublicMessage")
  const start = r.pos
  const groupId = r.vec()
  const epoch = r.u64()
  const senderType = r.u8()
  const sender = senderType === 1 || senderType === 2 ? r.u32() : -1
  r.vec()
  const contentType = r.u8()
  const proposal = contentType === 2 ? parseProposal(r) : undefined
  const commit = contentType === 3 ? parseCommit(r) : undefined
  if (!proposal && !commit) fail("expected an MLS proposal or commit")
  const content = r.since(start)
  const authStart = r.pos
  const signature = r.vec()
  const confirmationTag = commit ? r.vec() : EMPTY
  const auth = r.since(authStart)
  const membershipTag = senderType === 1 ? r.vec() : EMPTY
  return {
    groupId,
    epoch,
    senderType,
    sender,
    proposal,
    commit,
    content,
    auth,
    signature,
    confirmationTag,
    membershipTag,
  }
}

export const remove = (nodes: TreeNode[], l: number) => {
  if (nodes[2 * l]?.kind !== 1) fail("remove proposal for a blank leaf")
  for (const x of [2 * l, ...directPath(nodes, 2 * l)]) nodes[x] = undefined
  while (nodes.length > 1 && nodes.slice(root(nodes) + 1).every((n) => !n)) nodes.length = root(nodes)
}

export const add = (nodes: TreeNode[], leaf: Leaf) => {
  let x = nodes.findIndex((n, i) => i % 2 === 0 && !n)
  if (x < 0) {
    x = nodes.length + 1
    nodes.push(...Array<TreeNode>(nodes.length + 1).fill(undefined))
  }
  nodes[x] = leaf
  for (const d of directPath(nodes, x)) {
    const p = nodes[d] as Parent | undefined
    if (p) nodes[d] = { ...p, unmerged: [...p.unmerged, x / 2].sort((a, b) => a - b) }
  }
  return x
}

export const keySchedule = (joiner: Uint8Array, context: Uint8Array, psk: Uint8Array = ZERO) => {
  const member = extract(joiner, psk)
  const epoch = expandWithLabel(member, "epoch", context, NH)
  return {
    welcome: deriveSecret(member, "welcome"),
    epoch,
    init: deriveSecret(epoch, "init"),
    exporter: deriveSecret(epoch, "exporter"),
    confirm: deriveSecret(epoch, "confirm"),
    membership: deriveSecret(epoch, "membership"),
    authenticator: deriveSecret(epoch, "authentication"),
  }
}

export const groupContext = (groupId: Uint8Array, epoch: bigint, tree: Uint8Array, cth: Uint8Array, ext: Uint8Array) =>
  cat(u16(1), u16(2), vec(groupId), u64(epoch), vec(tree), vec(cth), ext)

const identities = (nodes: TreeNode[]) => {
  const ids = nodes.flatMap((n) => (n?.kind === 1 ? [hex(n.identity)] : []))
  if (new Set(ids).size !== ids.length) fail("duplicate identity in MLS group")
  return ids
}

const implant = (nodes: TreeNode[], path: number[], secret: Uint8Array, privs: Map<number, Uint8Array>) => {
  for (const x of path) {
    const pair = deriveKeyPair(deriveSecret(secret, "node"))
    if (!equal(pair.pub, nodes[x]?.enc ?? EMPTY)) fail("path secret does not match the ratchet tree")
    privs.set(x, pair.priv)
    secret = deriveSecret(secret, "path")
  }
  return secret
}

export type UpdatePath = NonNullable<ReturnType<typeof parseCommit>["path"]>

export const mergePath = (
  nodes: TreeNode[],
  privs: Map<number, Uint8Array>,
  me: number,
  committer: number,
  path: UpdatePath,
  added: number[],
  context: (treeHash: Uint8Array) => Uint8Array,
) => {
  const fdp = filteredPath(nodes, committer)
  if (fdp.length !== path.nodes.length) fail("update path has the wrong length")
  for (const x of directPath(nodes, committer)) {
    nodes[x] = undefined
    privs.delete(x)
  }
  fdp.forEach((p, i) => {
    nodes[p.node] = { kind: 2, enc: path.nodes[i]?.enc ?? EMPTY, parentHash: EMPTY, unmerged: [] }
  })
  nodes[committer] = path.leaf
  let parentHash = EMPTY
  for (const { node, copath } of fdp.toReversed()) {
    const p = nodes[node] as Parent
    p.parentHash = parentHash
    parentHash = hash(vec(p.enc), vec(parentHash), vec(treeHash(nodes, copath)))
  }
  if (!equal(parentHash, path.leaf.parentHash ?? EMPTY)) fail("update path parent hash mismatch")
  for (const x of [...privs.keys()]) if (!nodes[x]) privs.delete(x)
  const i = fdp.findIndex((p) => covers(p.copath, me))
  const targets = resolution(nodes, fdp[i]?.copath ?? -1).filter((x) => !added.includes(x))
  const j = targets.findIndex((x) => privs.has(x))
  const sealed = path.nodes[i]?.secrets[j] ?? fail("no decryptable path secret for this member")
  const key = privs.get(targets[j] as number) as Uint8Array
  const secret = decryptWithLabel(key, "UpdatePathNode", context(treeHash(nodes)), sealed.kem, sealed.ciphertext)
  return implant(
    nodes,
    fdp.slice(i).map((p) => p.node),
    secret,
    privs,
  )
}

export const createPath = (
  nodes: TreeNode[],
  privs: Map<number, Uint8Array>,
  me: number,
  sign: (tbs: Uint8Array) => Uint8Array,
  added: number[],
  context: (treeHash: Uint8Array) => Uint8Array,
) => {
  const fdp = filteredPath(nodes, me)
  for (const x of directPath(nodes, me)) {
    nodes[x] = undefined
    privs.delete(x)
  }
  let secret: Uint8Array = randomBytes(NH)
  const leafKey = deriveKeyPair(deriveSecret(secret, "node"))
  const secrets = fdp.map((p) => {
    secret = deriveSecret(secret, "path")
    const pair = deriveKeyPair(deriveSecret(secret, "node"))
    nodes[p.node] = { kind: 2, enc: pair.pub, parentHash: EMPTY, unmerged: [] }
    privs.set(p.node, pair.priv)
    return secret
  })
  let parentHash = EMPTY
  for (const { node, copath } of fdp.toReversed()) {
    const p = nodes[node] as Parent
    p.parentHash = parentHash
    parentHash = hash(vec(p.enc), vec(parentHash), vec(treeHash(nodes, copath)))
  }
  const old = nodes[me] as Leaf
  const tbs = cat(vec(leafKey.pub), old.body, u8(3), vec(parentHash), old.extensions)
  const leaf = parseLeaf(new Reader(cat(tbs, vec(sign(tbs)))))
  nodes[me] = leaf
  privs.set(me, leafKey.priv)
  for (const x of [...privs.keys()]) if (!nodes[x]) privs.delete(x)
  const ctx = context(treeHash(nodes))
  const sealed = fdp.map((p, i) => {
    const targets = resolution(nodes, p.copath).filter((x) => !added.includes(x))
    const ciphertexts = targets.map((x) => {
      const s = encryptWithLabel((nodes[x] as Leaf | Parent).enc, "UpdatePathNode", ctx, secrets[i] as Uint8Array)
      return cat(vec(s.kem), vec(s.ciphertext))
    })
    return cat(vec((nodes[p.node] as Parent).enc), vec(cat(...ciphertexts)))
  })
  return {
    path: cat(leaf.raw, vec(cat(...sealed))),
    commitSecret: deriveSecret(secret, "path"),
    pathSecret: (x: number) => secrets[fdp.findIndex((p) => covers(p.copath, x))],
  }
}

export interface Member {
  sig: KeyPair
  enc: KeyPair
  init: KeyPair
  leaf: Uint8Array
  keyPackage: Uint8Array
}

export const createMember = (userId: string): Member => {
  const sig = generateKeyPair()
  const enc = generateKeyPair()
  const init = generateKeyPair()
  const capabilities = cat(vec(u16(1)), vec(u16(2)), vec(EMPTY), vec(EMPTY), vec(u16(1)))
  const lifetime = cat(u64(0n), u64(0xffffffffffffffffn))
  const leafTbs = cat(
    vec(enc.pub),
    vec(sig.pub),
    u16(1),
    vec(u64(BigInt(userId))),
    capabilities,
    u8(1),
    lifetime,
    vec(EMPTY),
  )
  const leaf = cat(leafTbs, vec(signWithLabel(sig.priv, "LeafNodeTBS", leafTbs)))
  const tbs = cat(u16(1), u16(2), vec(init.pub), leaf, vec(EMPTY))
  return { sig, enc, init, leaf, keyPackage: cat(tbs, vec(signWithLabel(sig.priv, "KeyPackageTBS", tbs))) }
}

export class Group {
  nodes: TreeNode[]
  privs = new Map<number, Uint8Array>()
  readonly groupId: Uint8Array
  readonly extensions: Uint8Array
  readonly externalSenders: Uint8Array[]
  readonly me: number
  epoch: bigint
  cth: Uint8Array
  interim: Uint8Array
  secrets: ReturnType<typeof keySchedule>
  proposals = new Map<string, Proposal>()
  outbound: { commit: Uint8Array; next: Partial<Group> }[] = []
  private readonly signKey: Uint8Array

  constructor(
    member: Member,
    welcome: Uint8Array | { groupId: Uint8Array; externalSender: Uint8Array },
    tree?: Uint8Array,
    psks = new Map<string, Uint8Array>(),
  ) {
    this.signKey = member.sig.priv
    if (!(welcome instanceof Uint8Array)) {
      this.groupId = welcome.groupId
      this.externalSenders = [welcome.externalSender]
      this.extensions = vec(cat(u16(5), vec(vec(welcome.externalSender))))
      this.nodes = [parseLeaf(new Reader(member.leaf))]
      this.me = 0
      this.epoch = 0n
      this.cth = EMPTY
      this.privs.set(0, member.enc.priv)
      this.secrets = keySchedule(randomBytes(NH), this.context)
      this.interim = hash(vec(mac(this.secrets.confirm, EMPTY)))
      return
    }
    const w = new Reader(welcome)
    if (w.u16() !== 2) fail("unexpected MLS cipher suite")
    const ref = refHash("MLS 1.0 KeyPackage Reference", member.keyPackage)
    const entries = w.list((r) => ({ ref: r.vec(), kem: r.vec(), ciphertext: r.vec() }))
    const encrypted = w.vec()
    const mine = entries.find((s) => equal(s.ref, ref)) ?? fail("welcome is not for this key package")
    const secrets = new Reader(decryptWithLabel(member.init.priv, "Welcome", encrypted, mine.kem, mine.ciphertext))
    const joiner = secrets.vec()
    const pathSecret = secrets.optional((r) => r.vec())
    const ids = secrets.list((r) => {
      const start = r.pos
      if (r.u8() !== 1) fail("only external pre-shared keys are supported")
      const id = r.vec()
      r.vec()
      return { raw: r.since(start), psk: psks.get(hex(id)) ?? fail("unknown pre-shared key") }
    })
    const psk = ids.reduce(
      (secret, id, i) =>
        extract(
          expandWithLabel(extract(EMPTY, id.psk), "derived psk", cat(id.raw, u16(i), u16(ids.length)), NH),
          secret,
        ),
      ZERO,
    )
    const welcomeSecret = deriveSecret(extract(joiner, psk), "welcome")
    const key = expandWithLabel(welcomeSecret, "key", EMPTY, 16)
    const nonce = expandWithLabel(welcomeSecret, "nonce", EMPTY, 12)
    const info = new Reader(openAead(key, nonce, encrypted))
    if (info.u16() !== 1 || info.u16() !== 2) fail("unexpected MLS version or cipher suite")
    this.groupId = info.vec()
    this.epoch = info.u64()
    const contextTreeHash = info.vec()
    this.cth = info.vec()
    const extStart = info.pos
    const groupExtensions = info.list((r) => ({ type: r.u16(), data: r.vec() }))
    this.extensions = info.since(extStart)
    const context = info.since(0)
    const infoExtensions = info.list((r) => ({ type: r.u16(), data: r.vec() }))
    const tag = info.vec()
    const signer = 2 * info.u32()
    const tbs = info.since(0)
    const signature = info.vec()
    this.nodes = parseTree(
      tree ?? infoExtensions.find((e) => e.type === 2)?.data ?? fail("welcome has no ratchet tree"),
    )
    if (!equal(treeHash(this.nodes), contextTreeHash)) fail("ratchet tree does not match the group context")
    this.nodes.forEach((n, i) => {
      if (n?.kind === 1) verifyLeaf(n, this.groupId, i / 2)
    })
    const signerLeaf = this.nodes[signer]
    if (signerLeaf?.kind !== 1 || !verifyWithLabel(signerLeaf.sig, "GroupInfoTBS", tbs, signature))
      fail("invalid group info signature")
    this.me = this.nodes.findIndex((n) => n?.kind === 1 && equal(n.raw, member.leaf))
    if (this.me < 0) fail("welcome tree does not contain this member")
    identities(this.nodes)
    this.privs.set(this.me, member.enc.priv)
    if (pathSecret) {
      let lca = this.me
      while (!covers(lca, signer)) lca = parent(lca)
      implant(this.nodes, [lca, ...filteredPath(this.nodes, lca).map((p) => p.node)], pathSecret, this.privs)
    }
    this.secrets = keySchedule(joiner, context, psk)
    if (!equal(mac(this.secrets.confirm, this.cth), tag)) fail("invalid welcome confirmation tag")
    this.interim = hash(this.cth, vec(tag))
    this.externalSenders = new Reader(groupExtensions.find((e) => e.type === 5)?.data ?? vec(EMPTY)).list((r) => {
      const start = r.pos
      r.vec()
      if (r.u16() !== 1) fail("only basic MLS credentials are supported")
      r.vec()
      return r.since(start)
    })
  }

  get context(): Uint8Array {
    return groupContext(this.groupId, this.epoch, treeHash(this.nodes), this.cth, this.extensions)
  }

  get authenticator(): Uint8Array {
    return this.secrets.authenticator
  }

  get identities(): string[] {
    return identities(this.nodes).map((id) => BigInt(`0x${id}`).toString())
  }

  export(label: string, context: Uint8Array, length: number): Uint8Array {
    return expandWithLabel(deriveSecret(this.secrets.exporter, label), "exported", hash(context), length)
  }

  private verify(m: ReturnType<typeof parseMessage>) {
    if (!equal(m.groupId, this.groupId) || m.epoch !== this.epoch) fail("MLS message is for another group or epoch")
    const tbs = cat(u16(1), u16(1), m.content)
    if (m.senderType === 2) {
      const sender = this.externalSenders[m.sender]
      if (!sender || !verifyWithLabel(new Reader(sender).vec(), "FramedContentTBS", tbs, m.signature))
        fail("invalid external sender signature")
      return
    }
    const leaf = this.nodes[2 * m.sender]
    if (m.senderType !== 1 || leaf?.kind !== 1) fail("unknown MLS sender")
    const context = cat(tbs, this.context)
    if (!equal(mac(this.secrets.membership, cat(context, m.auth)), m.membershipTag)) fail("invalid membership tag")
    if (!verifyWithLabel((leaf as Leaf).sig, "FramedContentTBS", context, m.signature)) fail("invalid MLS signature")
  }

  proposal(r: Reader) {
    const m = parseMessage(r)
    if (!m.proposal) fail("expected an MLS proposal")
    this.verify(m)
    const ref = refHash("MLS 1.0 Proposal Reference", cat(u16(1), m.content, m.auth))
    return { ref, proposal: m.proposal as Proposal, external: m.senderType === 2 }
  }

  prepareCommit(queue = this.proposals): { commit: Uint8Array; welcome?: Uint8Array } {
    const proposals = [...queue.values()]
    const nodes = [...this.nodes]
    for (const p of proposals) if (p.type === 3) remove(nodes, p.removed)
    if (!nodes[this.me]) fail("cannot commit the removal of this member")
    const joiners = proposals.flatMap((p) => (p.type === 1 ? [p] : []))
    const added = joiners.map((p) => add(nodes, p.leaf))
    identities(nodes)
    const epoch = this.epoch + 1n
    const privs = new Map(this.privs)
    let commitSecret: Uint8Array = ZERO
    let path: Uint8Array = u8(0)
    let pathSecret = (_: number): Uint8Array | undefined => undefined
    if (!proposals.length || proposals.some((p) => p.type === 3)) {
      const made = createPath(
        nodes,
        privs,
        this.me,
        (tbs) => signWithLabel(this.signKey, "LeafNodeTBS", cat(tbs, vec(this.groupId), u32(this.me / 2))),
        added,
        (tree) => groupContext(this.groupId, epoch, tree, this.cth, this.extensions),
      )
      commitSecret = made.commitSecret
      path = cat(u8(1), made.path)
      pathSecret = made.pathSecret
    } else for (const x of [...privs.keys()]) if (!nodes[x]) privs.delete(x)
    const refs = [...queue.keys()].map((ref) => cat(u8(2), vec(unhex(ref))))
    const content = cat(
      vec(this.groupId),
      u64(this.epoch),
      u8(1),
      u32(this.me / 2),
      vec(EMPTY),
      u8(3),
      vec(cat(...refs)),
      path,
    )
    const tbs = cat(u16(1), u16(1), content, this.context)
    const signature = signWithLabel(this.signKey, "FramedContentTBS", tbs)
    const cth = hash(this.interim, cat(u16(1), content, vec(signature)))
    const context = groupContext(this.groupId, epoch, treeHash(nodes), cth, this.extensions)
    const joiner = expandWithLabel(extract(this.secrets.init, commitSecret), "joiner", context, NH)
    const secrets = keySchedule(joiner, context)
    const tag = mac(secrets.confirm, cth)
    const auth = cat(vec(signature), vec(tag))
    const commit = cat(u16(1), u16(1), content, auth, vec(mac(this.secrets.membership, cat(tbs, auth))))
    this.outbound = [
      ...this.outbound.slice(-15),
      { commit, next: { nodes, privs, epoch, cth, secrets, interim: hash(cth, vec(tag)) } },
    ]
    if (!joiners.length) return { commit }
    const infoTbs = cat(context, vec(cat(u16(2), vec(serializeTree(nodes)))), vec(tag), u32(this.me / 2))
    const info = cat(infoTbs, vec(signWithLabel(this.signKey, "GroupInfoTBS", infoTbs)))
    const key = expandWithLabel(secrets.welcome, "key", EMPTY, 16)
    const nonce = expandWithLabel(secrets.welcome, "nonce", EMPTY, 12)
    const encrypted = sealAead(key, nonce, info)
    const entries = joiners.map((p, i) => {
      const secret = pathSecret(added[i] as number)
      const groupSecrets = cat(vec(joiner), secret ? cat(u8(1), vec(secret)) : u8(0), vec(EMPTY))
      const sealed = encryptWithLabel(p.init, "Welcome", encrypted, groupSecrets)
      return cat(vec(refHash("MLS 1.0 KeyPackage Reference", p.keyPackage)), vec(sealed.kem), vec(sealed.ciphertext))
    })
    return { commit, welcome: cat(u16(2), vec(cat(...entries)), vec(encrypted)) }
  }

  commit(data: Uint8Array): boolean {
    const own = this.outbound.find((o) => equal(o.commit, data))
    if (own) {
      Object.assign(this, own.next, { outbound: [] })
      this.proposals.clear()
      return true
    }
    if (this.epoch === 0n) fail("unexpected commit before welcome")
    const m = parseMessage(new Reader(data))
    const commit = m.commit ?? fail("expected an MLS commit")
    if (m.senderType !== 1) fail("MLS commits must come from a member")
    this.verify(m)
    const proposals = commit.proposals.map(
      (p) => p.proposal ?? this.proposals.get(hex(p.ref)) ?? fail("commit references an unknown proposal"),
    )
    const nodes = [...this.nodes]
    const committer = 2 * m.sender
    const before = nodes[committer] as Leaf
    for (const p of proposals) if (p.type === 3) remove(nodes, p.removed)
    if (!nodes[this.me]) return false
    const added = proposals.flatMap((p) => (p.type === 1 ? [add(nodes, p.leaf)] : []))
    identities(nodes)
    const epoch = this.epoch + 1n
    const privs = new Map(this.privs)
    let commitSecret: Uint8Array = ZERO
    const path = commit.path
    if (!path && (!proposals.length || proposals.some((p) => p.type === 3))) fail("commit is missing its update path")
    if (path) {
      if (!equal(path.leaf.identity, before.identity)) fail("commit changes the committer's credential")
      if (path.leaf.source !== 3) fail("update path leaf must have the commit source")
      verifyLeaf(path.leaf, this.groupId, m.sender)
      commitSecret = mergePath(nodes, privs, this.me, committer, path, added, (tree) =>
        groupContext(this.groupId, epoch, tree, this.cth, this.extensions),
      )
    } else for (const x of [...privs.keys()]) if (!nodes[x]) privs.delete(x)
    const cth = hash(this.interim, cat(u16(1), m.content, vec(m.signature)))
    const context = groupContext(this.groupId, epoch, treeHash(nodes), cth, this.extensions)
    const secrets = keySchedule(
      expandWithLabel(extract(this.secrets.init, commitSecret), "joiner", context, NH),
      context,
    )
    if (!equal(mac(secrets.confirm, cth), m.confirmationTag)) fail("invalid commit confirmation tag")
    Object.assign(this, { nodes, privs, epoch, cth, secrets, interim: hash(cth, vec(m.confirmationTag)), outbound: [] })
    this.proposals.clear()
    return true
  }
}
