import { arg, defineFunction, defineModule } from "@/core/define"
import type { Ctx } from "@/core/runtime/run"
import { encode } from "@/core/stdlib/crypto"
import { DefeatError } from "@/core/syntax/ast"

const buffers = new WeakMap<Ctx, Map<string, Uint8Array>>()

const store = (ctx: Ctx) => {
  const map = buffers.get(ctx) ?? new Map<string, Uint8Array>()
  buffers.set(ctx, map)
  return map
}

const get = (ctx: Ctx, name: string) => store(ctx).get(name)

const alloc = (name: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.number()],
    run: (ctx, key, bytes) => {
      if (!Number.isInteger(bytes) || bytes < 0 || bytes > 16_777_216)
        throw new DefeatError(`${name}: bytes must be an integer from 0 to 16777216`)
      store(ctx).set(key, new Uint8Array(bytes))
    },
  })

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export default defineModule({
  name: "buffer",
  functions: [
    alloc("$bufferAlloc"),
    alloc("$bufferAllocUnsafe"),
    defineFunction({
      name: "$bufferLength",
      args: [arg.string()],
      run: (ctx, key) => get(ctx, key)?.length ?? null,
    }),
    defineFunction({
      name: "$bufferReadInt32",
      args: [arg.string(), arg.number()],
      run: (ctx, key, index) => {
        const b = get(ctx, key)
        return b ? view(b).getInt32(index, true) : 0
      },
    }),
    defineFunction({
      name: "$bufferWriteInt32",
      args: [arg.string(), arg.number(), arg.number()],
      run: (ctx, key, index, n) => {
        const b = get(ctx, key)
        if (b) view(b).setInt32(index, n, true)
      },
    }),
    defineFunction({
      name: "$bufferReadUtf8",
      args: [arg.string(), arg.number(), arg.number().optional()],
      run: (ctx, key, start, end) => {
        const b = get(ctx, key)
        return b ? new TextDecoder().decode(b.subarray(start, end || undefined)) : null
      },
    }),
    defineFunction({
      name: "$bufferWriteUtf8",
      args: [arg.string(), arg.number(), arg.string()],
      run: (ctx, key, index, text) => {
        const b = get(ctx, key)
        if (b && index < b.length) new TextEncoder().encodeInto(text, b.subarray(index))
      },
    }),
    defineFunction({
      name: "$bufferResize",
      args: [arg.string(), arg.number()],
      run: (ctx, key, length) => {
        const b = get(ctx, key)
        if (!b) return
        const next = new Uint8Array(length)
        next.set(b.subarray(0, length))
        store(ctx).set(key, next)
      },
    }),
    defineFunction({
      name: "$bufferToString",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, key, encoding) => {
        const b = get(ctx, key)
        return b ? encode(b, encoding || "utf8") : null
      },
    }),
  ],
})
