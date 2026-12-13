import { arg, defineFunction, defineModule } from "@/core/define"

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

const text = (name: string, fn: (s: string) => string) =>
  defineFunction({ name, args: [arg.string()], run: (_ctx, s) => fn(s) })

export default defineModule({
  name: "string",
  functions: [
    defineFunction({
      name: "$argCount",
      brackets: false,
      args: [arg.string()],
      run: (ctx, text) =>
        text === undefined
          ? ((ctx.data as { args?: string[] }).args?.length ?? 0)
          : text.split(/\s+/).filter(Boolean).length,
    }),
    text("$toUpperCase", (s) => s.toUpperCase()),
    text("$toLowerCase", (s) => s.toLowerCase()),
    text("$toTitleCase", (s) => s.replace(/\p{L}+/gu, (w) => w[0]?.toUpperCase() + w.slice(1).toLowerCase())),
    text("$trim", (s) => s.trim()),
    text("$reverseText", (s) => [...s].reverse().join("")),
    defineFunction({ name: "$charCount", args: [arg.string()], run: (_ctx, s) => [...s].length }),
    defineFunction({
      name: "$replace",
      args: [arg.string(), arg.string(), arg.string(), arg.number().optional()],
      run: (_ctx, s, match, replacement, times = -1) => {
        if (!match) return s
        const parts = s.split(match)
        if (times < 0 || times >= parts.length - 1) return parts.join(replacement)
        return parts.slice(0, times + 1).join(replacement) + match + parts.slice(times + 1).join(match)
      },
    }),
    defineFunction({
      name: "$sliceText",
      args: [arg.string(), arg.number(), arg.number().optional()],
      run: (_ctx, s, start, end) => s.slice(start, end),
    }),
    defineFunction({
      name: "$checkContains",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, queries) => queries.some((q) => s.includes(q)),
    }),
    defineFunction({
      name: "$startsWith",
      args: [arg.string(), arg.string()],
      run: (_ctx, s, prefix) => s.startsWith(prefix),
    }),
    defineFunction({
      name: "$endsWith",
      args: [arg.string(), arg.string()],
      run: (_ctx, s, suffix) => s.endsWith(suffix),
    }),
    defineFunction({
      name: "$repeat",
      args: [arg.string(), arg.number()],
      run: (_ctx, s, times) => s.repeat(Math.max(0, times)),
    }),
    defineFunction({
      name: "$padStart",
      args: [arg.string(), arg.number(), arg.string().optional()],
      run: (_ctx, s, length, fill) => s.padStart(length, fill),
    }),
    defineFunction({
      name: "$padEnd",
      args: [arg.string(), arg.number(), arg.string().optional()],
      run: (_ctx, s, length, fill) => s.padEnd(length, fill),
    }),
    defineFunction({
      name: "$splitText",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, s, separator = "") => s.split(separator),
    }),
    defineFunction({
      name: "$randomString",
      args: [arg.number()],
      run: (_ctx, length) => {
        const bytes = crypto.getRandomValues(new Uint8Array(Math.max(0, length)))
        return Array.from(bytes, (b) => ALPHANUMERIC[b % ALPHANUMERIC.length]).join("")
      },
    }),
  ],
})
