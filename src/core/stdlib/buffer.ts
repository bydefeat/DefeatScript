import { arg, defineFunction, defineModule } from "@/core/define"
import type { Ctx } from "@/core/runtime/run"
import { encode } from "@/core/stdlib/crypto"

const buffers = new WeakMap<Ctx, Map<string, Uint8Array>>()

const store = (ctx: Ctx) => {
  const map = buffers.get(ctx) ?? new Map<string, Uint8Array>()
  buffers.set(ctx, map)
  return map
}

const get = (ctx: Ctx, name: string) => store(ctx).get(name)

/**
 * Largest buffer (`each`), and most bytes of buffers one run and its $async code hold at once
 * (`total`): without a total, sixty buffers of the largest size are a gigabyte.
 */
export const bufferLimits = { each: 16_777_216, total: 67_108_864 }

const sized = (bytes: number) => {
  if (!Number.isInteger(bytes) || bytes < 0 || bytes > bufferLimits.each)
    throw new RangeError(`bytes must be an integer from 0 to ${bufferLimits.each}`)
  return bytes
}

/** Stores a new buffer of `bytes` under `key`, the one it replaces given back first. */
const put = (ctx: Ctx, name: string, key: string, bytes: number, from?: Uint8Array) => {
  const map = store(ctx)
  const old = map.get(key)?.length ?? 0
  ctx.reserveBytes(sized(bytes) - old, bufferLimits.total, name)
  const next = new Uint8Array(bytes)
  if (from) next.set(from.subarray(0, bytes))
  map.set(key, next)
}

const alloc = (name: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.number()],
    run: (ctx, key, bytes) => put(ctx, name, key, bytes),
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
        return b ? new TextDecoder().decode(b.subarray(start, end)) : null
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
        if (b) put(ctx, "$bufferResize", key, length, b)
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
