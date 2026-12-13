import { arg, defineFunction, defineModule } from "@/core/define"
import { DefeatError } from "@/core/syntax/ast"

const digest = (name: string, algorithm: string) =>
  defineFunction({
    name,
    args: [arg.string()],
    run: async (_ctx, text) => {
      const hash = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text))
      return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("")
    },
  })

export default defineModule({
  name: "crypto",
  functions: [
    defineFunction({ name: "$randomUUID", run: () => crypto.randomUUID() }),
    digest("$sha1", "SHA-1"),
    digest("$sha256", "SHA-256"),
    digest("$sha512", "SHA-512"),
    defineFunction({
      name: "$base64Encode",
      args: [arg.string()],
      run: (_ctx, text) => {
        let binary = ""
        for (const b of new TextEncoder().encode(text)) binary += String.fromCharCode(b)
        return btoa(binary)
      },
    }),
    defineFunction({
      name: "$base64Decode",
      args: [arg.string()],
      run: (_ctx, text) => {
        try {
          return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)))
        } catch {
          throw new DefeatError("Invalid base64")
        }
      },
    }),
    defineFunction({ name: "$encodeURIComponent", args: [arg.string()], run: (_ctx, s) => encodeURIComponent(s) }),
    defineFunction({
      name: "$decodeURIComponent",
      args: [arg.string()],
      run: (_ctx, s) => {
        try {
          return decodeURIComponent(s)
        } catch {
          throw new DefeatError("Invalid URI component")
        }
      },
    }),
  ],
})
