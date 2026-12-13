import { Buffer } from "node:buffer"
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto"
import { cat, text, u8, u16, u32, vec } from "@/discord/voice/dave/tls"

export const NH = 32
const ZERO = new Uint8Array(NH)
const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

export const hash = (...parts: Uint8Array[]) =>
  new Uint8Array(
    createHash("sha256")
      .update(cat(...parts))
      .digest(),
  )

export const mac = (key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(createHmac("sha256", key).update(data).digest())

export const extract = (salt: Uint8Array, ikm: Uint8Array) => mac(salt.length ? salt : ZERO, ikm)

export const expand = (prk: Uint8Array, info: Uint8Array, length: number): Uint8Array => {
  const out: Uint8Array[] = []
  let t = new Uint8Array(0)
  for (let i = 1; out.length * NH < length; i++) {
    t = mac(prk, cat(t, info, u8(i)))
    out.push(t)
  }
  return cat(...out).subarray(0, length)
}

export const expandWithLabel = (secret: Uint8Array, label: string, context: Uint8Array, length: number) =>
  expand(secret, cat(u16(length), vec(`MLS 1.0 ${label}`), vec(context)), length)

export const deriveSecret = (secret: Uint8Array, label: string) => expandWithLabel(secret, label, new Uint8Array(0), NH)

export const deriveTreeSecret = (secret: Uint8Array, label: string, generation: number, length: number) =>
  expandWithLabel(secret, label, u32(generation), length)

export const refHash = (label: string, value: Uint8Array) => hash(vec(label), vec(value))

const jwk = (pub: Uint8Array, priv?: Uint8Array) => ({
  kty: "EC",
  crv: "P-256",
  x: Buffer.from(pub.subarray(1, 33)).toString("base64url"),
  y: Buffer.from(pub.subarray(33, 65)).toString("base64url"),
  ...(priv && { d: Buffer.from(priv).toString("base64url") }),
})

export interface KeyPair {
  priv: Uint8Array
  pub: Uint8Array
}

export const publicKey = (priv: Uint8Array): Uint8Array => {
  const ecdh = createECDH("prime256v1")
  ecdh.setPrivateKey(priv)
  return new Uint8Array(ecdh.getPublicKey())
}

const signContent = (label: string, content: Uint8Array) => cat(vec(`MLS 1.0 ${label}`), vec(content))

export const signWithLabel = (priv: Uint8Array, label: string, content: Uint8Array) =>
  new Uint8Array(
    sign("sha256", signContent(label, content), createPrivateKey({ key: jwk(publicKey(priv), priv), format: "jwk" })),
  )

export const verifyWithLabel = (pub: Uint8Array, label: string, content: Uint8Array, signature: Uint8Array) => {
  try {
    return verify("sha256", signContent(label, content), createPublicKey({ key: jwk(pub), format: "jwk" }), signature)
  } catch {
    return false
  }
}

export const sealAead = (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad = new Uint8Array(0)) => {
  const c = createCipheriv("aes-128-gcm", key, nonce)
  c.setAAD(aad)
  return cat(c.update(data), c.final(), c.getAuthTag())
}

export const openAead = (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad = new Uint8Array(0)) => {
  const d = createDecipheriv("aes-128-gcm", key, nonce)
  d.setAAD(aad)
  d.setAuthTag(data.subarray(-16))
  return cat(d.update(data.subarray(0, -16)), d.final())
}

const KEM_ID = cat(text("KEM"), u16(0x10))
const HPKE_ID = cat(text("HPKE"), u16(0x10), u16(1), u16(1))

const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  extract(salt, cat(text("HPKE-v1"), suite, text(label), ikm))

const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) =>
  expand(prk, cat(u16(length), text("HPKE-v1"), suite, text(label), info), length)

export const deriveKeyPair = (ikm: Uint8Array): KeyPair => {
  const prk = labeledExtract(KEM_ID, new Uint8Array(0), "dkp_prk", ikm)
  for (let counter = 0; counter < 256; counter++) {
    const priv = labeledExpand(KEM_ID, prk, "candidate", u8(counter), 32)
    const n = BigInt(`0x${Buffer.from(priv).toString("hex")}`)
    if (n !== 0n && n < ORDER) return { priv, pub: publicKey(priv) }
  }
  throw new Error("DeriveKeyPair failed")
}

export const generateKeyPair = () => deriveKeyPair(randomBytes(32))

const dh = (priv: Uint8Array, pub: Uint8Array) => {
  const ecdh = createECDH("prime256v1")
  ecdh.setPrivateKey(priv)
  return new Uint8Array(ecdh.computeSecret(pub))
}

const hpkeKey = (dhSecret: Uint8Array, enc: Uint8Array, pubR: Uint8Array, info: Uint8Array) => {
  const prk = labeledExtract(KEM_ID, new Uint8Array(0), "eae_prk", dhSecret)
  const shared = labeledExpand(KEM_ID, prk, "shared_secret", cat(enc, pubR), NH)
  const empty = new Uint8Array(0)
  const context = cat(
    u8(0),
    labeledExtract(HPKE_ID, empty, "psk_id_hash", empty),
    labeledExtract(HPKE_ID, empty, "info_hash", info),
  )
  const secret = labeledExtract(HPKE_ID, shared, "secret", empty)
  return {
    key: labeledExpand(HPKE_ID, secret, "key", context, 16),
    nonce: labeledExpand(HPKE_ID, secret, "base_nonce", context, 12),
  }
}

const encryptContext = (label: string, context: Uint8Array) => cat(vec(`MLS 1.0 ${label}`), vec(context))

export const encryptWithLabel = (pub: Uint8Array, label: string, context: Uint8Array, plaintext: Uint8Array) => {
  const eph = generateKeyPair()
  const { key, nonce } = hpkeKey(dh(eph.priv, pub), eph.pub, pub, encryptContext(label, context))
  return { kem: eph.pub, ciphertext: sealAead(key, nonce, plaintext) }
}

export const decryptWithLabel = (
  priv: Uint8Array,
  label: string,
  context: Uint8Array,
  kem: Uint8Array,
  ciphertext: Uint8Array,
) => {
  const { key, nonce } = hpkeKey(dh(priv, kem), kem, publicKey(priv), encryptContext(label, context))
  return openAead(key, nonce, ciphertext)
}
