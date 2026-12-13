import { arg, defineFunction, defineModule } from "@/core/define"
import type { Value } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

type Container = Value[] | { [key: string]: Value }

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])

const keysOf = (path: string): string[] => {
  const keys = path.split(".")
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
    const copy = [...v]
    if (next === undefined) copy.splice(Number(key), 1)
    else copy[Number(key)] = next
    return copy
  }
  const copy: Record<string, Value> = isContainer(v) && !Array.isArray(v) ? { ...v } : {}
  if (next === undefined) delete copy[key]
  else copy[key] = next
  return copy
}

const parse = (text: string): Value => {
  try {
    return JSON.parse(text)
  } catch {
    throw new DefeatError("Invalid JSON")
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

export default defineModule({
  name: "json",
  functions: [
    defineFunction({ name: "$jsonParse", args: [arg.string()], run: (_ctx, text) => parse(text) }),
    defineFunction({
      name: "$jsonStringify",
      args: [arg.any(), arg.number().optional()],
      run: (_ctx, v, indent) => JSON.stringify(v, null, indent),
    }),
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
      run: (_ctx, v, path) => getPath(object(v), keysOf(path)) ?? null,
    }),
    defineFunction({
      name: "$jsonHas",
      args: [arg.any(), arg.string()],
      run: (_ctx, v, path) => getPath(object(v), keysOf(path)) !== undefined,
    }),
    defineFunction({
      name: "$jsonSet",
      args: [arg.any(), arg.string(), arg.any()],
      run: (_ctx, v, path, value) => setPath(object(v), keysOf(path), value),
    }),
    defineFunction({
      name: "$jsonDelete",
      args: [arg.any(), arg.string()],
      run: (_ctx, v, path) => setPath(object(v), keysOf(path), undefined),
    }),
    defineFunction({ name: "$jsonKeys", args: [arg.any()], run: (_ctx, v) => Object.keys(object(v)) }),
    defineFunction({ name: "$jsonValues", args: [arg.any()], run: (_ctx, v) => Object.values(object(v)) }),
  ],
})
