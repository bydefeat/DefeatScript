import { createHash } from "node:crypto"
import zlib from "node:zlib"
import { arg, defineFunction, defineModule } from "@/core/define"
import { MAX_STRING } from "@/core/stdlib/limits"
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

const digest = (name: string, algorithm: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string().optional()],
    run: (_ctx, text, encoding) => encode(createHash(algorithm).update(text).digest(), encoding || "hex"),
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

const SALTED = "v2:"

const aesKey = async (key: string, salt: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    await crypto.subtle.importKey("raw", utf8(key), "PBKDF2", false, ["deriveKey"]),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )

export default defineModule({
  name: "crypto",
  functions: [
    defineFunction({ name: "$randomUUID", run: () => crypto.randomUUID() }),
    digest("$sha1", "sha1"),
    digest("$sha256", "sha256"),
    digest("$sha512", "sha512"),
    digest("$md5", "md5"),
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
          const bytes = await new Promise<Uint8Array>((resolve, reject) =>
            zlib.inflate(decode(input, encoding || "hex"), { maxOutputLength: MAX_STRING }, (e, out) =>
              e ? reject(e) : resolve(out),
            ),
          )
          return encode(bytes, "utf8")
        } catch (e) {
          if (e instanceof DefeatError) throw e
          if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE")
            throw new DefeatError(`$inflate: the data inflates to more than ${MAX_STRING} bytes`)
          throw new DefeatError("$inflate: input is not valid deflate data")
        }
      },
    }),
    defineFunction({
      name: "$encrypt",
      args: [arg.string(), arg.string()],
      run: async (_ctx, text, key) => {
        const salt = crypto.getRandomValues(new Uint8Array(16))
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const data = new Uint8Array(
          await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(key, salt), utf8(text)),
        )
        return SALTED + encode(salt) + encode(iv) + encode(data)
      },
    }),
    defineFunction({
      name: "$decrypt",
      args: [arg.string(), arg.string()],
      run: async (_ctx, text, key) => {
        try {
          const salted = text.startsWith(SALTED)
          const bytes = decode(salted ? text.slice(SALTED.length) : text)
          const salt = salted ? bytes.slice(0, 16) : utf8("defeat")
          const rest = salted ? bytes.slice(16) : bytes
          const data = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: rest.slice(0, 12) },
            await aesKey(key, salt),
            rest.slice(12),
          )
          return encode(new Uint8Array(data), "utf8")
        } catch {
          throw new DefeatError("$decrypt: wrong key or corrupted text")
        }
      },
    }),
  ],
})
