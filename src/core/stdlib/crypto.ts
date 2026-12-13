import { arg, defineFunction, defineModule } from "@/core/define"
import { DefeatError } from "@/core/syntax/ast"

const latin1 = (bytes: Uint8Array) => {
  let s = ""
  for (const b of bytes) s += String.fromCharCode(b)
  return s
}

export const encode = (bytes: Uint8Array, encoding = "hex"): string => {
  switch (encoding.toLowerCase()) {
    case "hex":
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
    case "base64":
      return btoa(latin1(bytes))
    case "base64url":
      return btoa(latin1(bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    case "utf8":
    case "utf-8":
      return new TextDecoder().decode(bytes)
    case "latin1":
    case "binary":
    case "ascii":
      return latin1(bytes)
    default:
      throw new DefeatError(`Unknown encoding "${encoding}", use hex, base64, base64url, utf8 or latin1`)
  }
}

export const decode = (text: string, encoding = "hex"): Uint8Array => {
  switch (encoding.toLowerCase()) {
    case "hex":
      if (!/^([0-9a-f]{2})*$/i.test(text)) throw new DefeatError("Invalid hex input")
      return Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16))
    case "base64":
    case "base64url":
      try {
        return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
      } catch {
        throw new DefeatError("Invalid base64")
      }
    case "latin1":
    case "binary":
    case "ascii":
      return Uint8Array.from(text, (c) => c.charCodeAt(0) & 255)
    default:
      return new TextEncoder().encode(text)
  }
}

const utf8 = (text: string) => new TextEncoder().encode(text)

const md5 = (input: Uint8Array): Uint8Array => {
  const s = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
  const k = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0)
  const len = ((input.length + 8) >> 6) * 64 + 64
  const data = new Uint8Array(len)
  data.set(input)
  data[input.length] = 0x80
  const view = new DataView(data.buffer)
  view.setUint32(len - 8, (input.length * 8) >>> 0, true)
  view.setUint32(len - 4, Math.floor(input.length / 0x20000000), true)
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
  for (let off = 0; off < len; off += 64) {
    let [a, b, c, d] = h as [number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const round = i >> 4
      const f = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round] as number
      const g = [i, (5 * i + 1) % 16, (3 * i + 5) % 16, (7 * i) % 16][round] as number
      const sum = (a + f + (k[i] as number) + view.getUint32(off + g * 4, true)) | 0
      const shift = s[round * 4 + (i % 4)] as number
      a = d
      d = c
      c = b
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0
    }
    h[0] = ((h[0] as number) + a) | 0
    h[1] = ((h[1] as number) + b) | 0
    h[2] = ((h[2] as number) + c) | 0
    h[3] = ((h[3] as number) + d) | 0
  }
  const out = new DataView(new ArrayBuffer(16))
  for (const [i, v] of h.entries()) out.setUint32(i * 4, v, true)
  return new Uint8Array(out.buffer)
}

const digest = (name: string, algorithm: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string().optional()],
    run: async (_ctx, text, encoding) =>
      encode(new Uint8Array(await crypto.subtle.digest(algorithm, utf8(text))), encoding || "hex"),
  })

const uri = (name: string, fn: (s: string) => string) =>
  defineFunction({
    name,
    args: [arg.string()],
    run: (_ctx, s) => {
      try {
        return fn(s)
      } catch {
        throw new DefeatError(`${name}: invalid URI input`)
      }
    },
  })

const stream = async (bytes: Uint8Array, transform: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(transform)).arrayBuffer())

const aesKey = async (key: string) =>
  crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: utf8("defeat"), iterations: 100_000, hash: "SHA-256" },
    await crypto.subtle.importKey("raw", utf8(key), "PBKDF2", false, ["deriveKey"]),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )

export default defineModule({
  name: "crypto",
  functions: [
    defineFunction({ name: "$randomUUID", run: () => crypto.randomUUID() }),
    digest("$sha1", "SHA-1"),
    digest("$sha256", "SHA-256"),
    digest("$sha512", "SHA-512"),
    defineFunction({
      name: "$md5",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, text, encoding) => encode(md5(utf8(text)), encoding || "hex"),
    }),
    defineFunction({
      name: "$base64Encode",
      args: [arg.string()],
      run: (_ctx, text) => encode(utf8(text), "base64"),
    }),
    defineFunction({
      name: "$base64Decode",
      args: [arg.string()],
      run: (_ctx, text) => encode(decode(text, "base64"), "utf8"),
    }),
    uri("$encodeURIComponent", encodeURIComponent),
    uri("$decodeURIComponent", decodeURIComponent),
    uri("$encodeURI", encodeURI),
    uri("$decodeURI", decodeURI),
    defineFunction({
      name: "$createQueryParams",
      args: [arg.string().rest()],
      run: (_ctx, pairs) => {
        const params = new URLSearchParams()
        for (let i = 0; i < pairs.length; i += 2) params.append(pairs[i] as string, pairs[i + 1] ?? "")
        return params.toString()
      },
    }),
    defineFunction({
      name: "$randomBytes",
      args: [arg.number()],
      run: (_ctx, length) => {
        if (!Number.isInteger(length) || length < 0 || length > 65536)
          throw new DefeatError("$randomBytes: length must be an integer from 0 to 65536")
        return encode(crypto.getRandomValues(new Uint8Array(length)))
      },
    }),
    defineFunction({
      name: "$deflate",
      args: [arg.string(), arg.string().optional()],
      run: async (_ctx, input, encoding) =>
        encode(await stream(utf8(input), new CompressionStream("deflate")), encoding || "hex"),
    }),
    defineFunction({
      name: "$inflate",
      args: [arg.string(), arg.string().optional()],
      run: async (_ctx, input, encoding) => {
        try {
          return encode(await stream(decode(input, encoding || "hex"), new DecompressionStream("deflate")), "utf8")
        } catch (e) {
          throw e instanceof DefeatError ? e : new DefeatError("$inflate: input is not valid deflate data")
        }
      },
    }),
    defineFunction({
      name: "$encrypt",
      args: [arg.string(), arg.string()],
      run: async (_ctx, text, key) => {
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(key), utf8(text)))
        return encode(iv) + encode(data)
      },
    }),
    defineFunction({
      name: "$decrypt",
      args: [arg.string(), arg.string()],
      run: async (_ctx, text, key) => {
        try {
          const bytes = decode(text)
          const data = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: bytes.slice(0, 12) },
            await aesKey(key),
            bytes.slice(12),
          )
          return encode(new Uint8Array(data), "utf8")
        } catch {
          throw new DefeatError("$decrypt: wrong key or corrupted text")
        }
      },
    }),
  ],
})
