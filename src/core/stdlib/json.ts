import { arg, defineFunction, defineModule } from "@/core/define"
import type { Ctx } from "@/core/runtime/run"
import { joinBounded, stringify, toJSON, type Value } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

type Container = Value[] | { [key: string]: Value }

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])

const guard = (keys: string[]): string[] => {
  for (const k of keys) if (FORBIDDEN.has(k)) throw new DefeatError(`Key "${k}" is not allowed`)
  return keys
}

const isContainer = (v: Value | undefined): v is Container => typeof v === "object" && v !== null

const child = (v: Value | undefined, key: string): Value | undefined =>
  isContainer(v) && Object.hasOwn(v, key) ? (v as Record<string, Value>)[key] : undefined

const getPath = (v: Value, keys: string[]) => keys.reduce<Value | undefined>(child, v)

const setPath = (v: Value | undefined, keys: string[], value: Value | undefined): Value => {
  const [key, ...rest] = keys as [string, ...string[]]
  const next = rest.length ? setPath(child(v, key), rest, value) : value
  if (Array.isArray(v) && /^\d+$/.test(key)) {
    // an index past the end would make a sparse array that later copies fill in, one key can allocate gigabytes
    if (Number(key) > v.length) throw new DefeatError(`Index ${key} is past the end of an array of ${v.length}`)
    const copy = [...v]
    if (next === undefined) copy.splice(Number(key), 1)
    else copy[Number(key)] = next
    return copy
  }
  // a name on an array would turn the whole array into an object holding only that name
  if (Array.isArray(v)) {
    if (next === undefined) return v as Value
    throw new DefeatError(`"${key}" is not an index of an array`)
  }
  const copy: Record<string, Value> = isContainer(v) ? { ...(v as Record<string, Value>) } : {}
  if (next === undefined) delete copy[key]
  else copy[key] = next
  return copy
}

/**
 * The JSON text with every integer too large for a number (snowflakes, 64-bit ids) put in quotes, so
 * it parses to its exact digits instead of a rounded number. Strings in the JSON are left alone, and
 * so is anything that is not a valid JSON number (-0012…): quoting it would make invalid JSON valid.
 */
export const quoteBigIntegers = (text: string): string => {
  if (!/\d{16}/.test(text)) return text
  let out = ""
  let last = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 34) {
      // skip a string, escapes included
      for (i++; i < text.length && text.charCodeAt(i) !== 34; i++) if (text.charCodeAt(i) === 92) i++
      continue
    }
    if (c !== 45 && (c < 48 || c > 57)) continue
    let end = i + 1
    while (end < text.length && /[\d.eE+-]/.test(text.charAt(end))) end++
    const token = text.slice(i, end)
    if (/^-?[1-9]\d{15,}$/.test(token) && !Number.isSafeInteger(Number(token))) {
      out += `${text.slice(last, i)}"${token}"`
      last = end
    }
    i = end - 1
  }
  return out + text.slice(last)
}

const parse = (text: string): Value => {
  try {
    return JSON.parse(quoteBigIntegers(text))
  } catch {
    throw new DefeatError("Invalid JSON")
  }
}

export const parseJSON = (v: Value): Value => {
  if (typeof v !== "string") return v
  try {
    return JSON.parse(quoteBigIntegers(v))
  } catch {
    return v
  }
}

const object = (v: Value): Record<string, Value> => {
  if (isContainer(v)) return v as Record<string, Value>
  if (typeof v === "string") {
    const parsed = parse(v)
    if (isContainer(parsed)) return parsed as Record<string, Value>
  }
  throw new DefeatError("Expected a JSON object or array")
}

const stored = (ctx: Ctx, name: string) => {
  const v = ctx.scope.get(name)
  return isContainer(v) ? (v as Record<string, Value>) : undefined
}

const update = (ctx: Ctx, keys: string[], value: Value | undefined): boolean => {
  const [name, ...path] = guard(keys) as [string, ...string[]]
  if (!path.length) {
    if (value === undefined) return ctx.scope.delete(name)
    ctx.scope.set(name, value)
    return true
  }
  const root = ctx.scope.get(name)
  const parent = path.length > 1 ? getPath(root ?? null, path.slice(0, -1)) : root
  if (!isContainer(parent)) return false
  if (value === undefined && child(parent, path.at(-1) as string) === undefined) return false
  ctx.scope.set(name, setPath(root, path, value))
  return true
}

export default defineModule({
  name: "json",
  functions: [
    defineFunction({ name: "$jsonParse", args: [arg.string()], run: (_ctx, text) => parse(text) }),
    defineFunction({
      name: "$isJSON",
      args: [arg.string()],
      run: (_ctx, text) => {
        try {
          JSON.parse(text)
          return true
        } catch {
          return false
        }
      },
    }),
    defineFunction({
      name: "$jsonGet",
      args: [arg.any(), arg.string()],
      run: (_ctx, v, path) => getPath(object(v), guard(path.split("."))) ?? null,
    }),
    defineFunction({
      name: "$jsonLoad",
      args: [arg.string(), arg.any()],
      run: (ctx, name, json) => ctx.scope.set(name, parseJSON(json)),
    }),
    defineFunction({
      name: "$jsonStringify",
      args: [arg.string(), arg.number().optional()],
      run: (ctx, name, space) => toJSON(ctx.scope.get(name), { space: space || undefined }),
    }),
    defineFunction({
      name: "$jsonSet",
      args: [arg.any().rest()],
      run: (ctx, args) => {
        if (args.length < 2) throw new DefeatError("$jsonSet needs at least a variable and a value")
        return update(ctx, args.slice(0, -1).map(stringify), parseJSON(args.at(-1) as Value))
      },
    }),
    defineFunction({
      name: "$jsonDelete",
      args: [arg.string().rest()],
      run: (ctx, keys) => update(ctx, keys, undefined),
    }),
    defineFunction({
      name: "$jsonHas",
      args: [arg.string(), arg.string()],
      run: (ctx, name, key) => {
        const json = stored(ctx, name)
        return json && Object.hasOwn(json, key)
      },
    }),
    defineFunction({
      name: "$jsonKeys",
      args: [arg.string()],
      run: (ctx, name) => {
        const json = stored(ctx, name)
        return json && Object.keys(json)
      },
    }),
    defineFunction({
      name: "$jsonValues",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, name, sep = ", ") => {
        const json = stored(ctx, name)
        return json && joinBounded(Object.values(json), sep)
      },
    }),
    defineFunction({
      name: "$jsonEntries",
      args: [arg.string()],
      run: (ctx, name) => {
        const json = stored(ctx, name)
        return json && Object.entries(json)
      },
    }),
    defineFunction({
      name: "$jsonFromEntries",
      args: [arg.string()],
      run: (ctx, name) => {
        const entries = ctx.scope.get(name)
        if (!Array.isArray(entries) || !entries.every((e) => Array.isArray(e))) return
        return Object.fromEntries(entries.map(([k, v]) => [stringify(k), v ?? null]))
      },
    }),
    defineFunction({
      name: "$jsonAssign",
      args: [arg.string(), arg.string().optional(), arg.any().rest()],
      run: (ctx, name, other, objects) => {
        const json = stored(ctx, name)
        if (!json) return
        const merged = objects.reduce<Value>((acc, o) => ({ ...(acc as object), ...object(parseJSON(o)) }), json)
        if (!other) return merged
        ctx.scope.set(other, merged)
      },
    }),
  ],
})
