import { arg, defineFunction, defineModule } from "@/core/define"
import { sized } from "@/core/stdlib/limits"
import { compileRegex } from "@/core/stdlib/regex"

const ALPHANUMERIC = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
const DISCORD_EPOCH = 1420070400000n
let increment = 0n

const text = (name: string, fn: (s: string) => string) =>
  defineFunction({ name, args: [arg.string()], run: (_ctx, s) => fn(s) })

const capitalize = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()

const words = (s: string) =>
  s
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[^\p{L}\d]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase())

const limited = (amount: number | undefined, replacement: string) => {
  let i = 0
  return (m: string) => (amount === undefined || amount < 0 || ++i <= amount ? replacement : m)
}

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
    defineFunction({
      name: "$toUpperCase",
      args: [arg.string().rest()],
      run: (_ctx, values) => values.join(";").toUpperCase(),
    }),
    defineFunction({
      name: "$toLowerCase",
      args: [arg.string().rest()],
      run: (_ctx, values) => values.join(";").toLowerCase(),
    }),
    text("$toTitleCase", (s) => s.split(/ +/).map(capitalize).join(" ")),
    text("$toCamelCase", (s) =>
      words(s)
        .map((w, i) => (i ? capitalize(w) : w))
        .join(""),
    ),
    text("$toKebabCase", (s) => words(s).join("-")),
    text("$toSnakeCase", (s) => words(s).join("_")),
    text("$trim", (s) => s.trim()),
    text("$trimStart", (s) => s.trimStart()),
    text("$trimEnd", (s) => s.trimEnd()),
    text("$trimLines", (s) =>
      s
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .join("\n"),
    ),
    text("$reverseText", (s) => [...s].reverse().join("")),
    defineFunction({
      name: "$charCount",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, s, char) => (char === undefined ? s.length : s.split(char).length - 1),
    }),
    defineFunction({
      name: "$charCodeAt",
      args: [arg.string(), arg.number()],
      run: (_ctx, s, i) => s.charCodeAt(i),
    }),
    defineFunction({
      name: "$fromCharCode",
      args: [arg.number().rest()],
      run: (_ctx, codes) => String.fromCharCode(...codes),
    }),
    defineFunction({
      name: "$localeCompare",
      args: [arg.string(), arg.string()],
      run: (_ctx, a, b) => a.localeCompare(b),
    }),
    defineFunction({
      name: "$replace",
      args: [arg.string(), arg.string(), arg.string(), arg.number().optional()],
      run: (_ctx, s, match, replacement, amount) => s.replaceAll(match, limited(amount, replacement)),
    }),
    defineFunction({
      name: "$replaceRegex",
      args: [arg.string(), arg.string(), arg.string(), arg.string(), arg.number().optional()],
      run: (_ctx, s, pattern, flags, replacement, amount) => {
        const regex = compileRegex(pattern, flags)
        return amount === undefined || amount < 0
          ? s.replace(regex, replacement)
          : s.replace(regex, limited(amount, replacement))
      },
    }),
    defineFunction({
      name: "$advancedReplace",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, pairs) => {
        for (let i = 0; i < pairs.length; i += 2) s = s.replaceAll(pairs[i] ?? "", pairs[i + 1] ?? "")
        return s
      },
    }),
    defineFunction({
      name: "$sliceText",
      args: [arg.string(), arg.number().optional(), arg.number().optional()],
      run: (_ctx, s, start, end) => s.trim().split(/ +/).slice(start, end).join(" "),
    }),
    defineFunction({
      name: "$cropArgs",
      args: [arg.string(), arg.number(), arg.number().optional()],
      run: (_ctx, s, start, end) => s.split(/ +/).slice(start, end).join(" "),
    }),
    defineFunction({
      name: "$cropText",
      args: [arg.string(), arg.number(), arg.number().optional(), arg.string().optional()],
      run: (_ctx, s, start, end, ending) => {
        const cropped = s.slice(start, end)
        return ending && end !== undefined && s.length > end ? cropped + ending : cropped
      },
    }),
    defineFunction({
      name: "$checkContains",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, queries) => queries.some((q) => s.includes(q)),
    }),
    defineFunction({
      name: "$startsWith",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, values) => values.some((v) => s.startsWith(v)),
    }),
    defineFunction({
      name: "$endsWith",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, values) => values.some((v) => s.endsWith(v)),
    }),
    defineFunction({
      name: "$repeat",
      args: [arg.string(), arg.number()],
      run: (_ctx, s, times) => {
        const n = Math.max(0, Math.floor(times))
        sized("$repeat", n * s.length)
        return s.repeat(n)
      },
    }),
    defineFunction({
      name: "$padStart",
      args: [arg.string(), arg.number(), arg.string().optional()],
      run: (_ctx, s, length, fill) => s.padStart(sized("$padStart", length), fill || undefined),
    }),
    defineFunction({
      name: "$padEnd",
      args: [arg.string(), arg.number(), arg.string().optional()],
      run: (_ctx, s, length, fill) => s.padEnd(sized("$padEnd", length), fill || undefined),
    }),
    defineFunction({
      name: "$randomString",
      args: [arg.number(), arg.string().optional()],
      run: (_ctx, length, chars) => {
        const pool = [...(chars || ALPHANUMERIC)]
        return Array.from(
          { length: sized("$randomString", length) },
          () => pool[Math.floor(Math.random() * pool.length)],
        ).join("")
      },
    }),
    defineFunction({
      name: "$randomText",
      args: [arg.string().rest()],
      run: (_ctx, texts) => texts[Math.floor(Math.random() * texts.length)],
    }),
    defineFunction({
      name: "$snowflake",
      run: () => {
        increment = (increment + 1n) % 4096n
        return (((BigInt(Date.now()) - DISCORD_EPOCH) << 22n) | increment).toString()
      },
    }),
  ],
})
