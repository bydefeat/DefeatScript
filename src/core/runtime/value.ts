import { MAX_STRING } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

export type Value = string | number | boolean | bigint | null | readonly Value[] | { readonly [key: string]: Value }

export interface JSONOptions {
  space?: string | number
  max?: number
  nonFinite?: "null" | "text"
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what JSON escapes
const ESCAPED = /["\\\u0000-\u001f\ud800-\udfff]/
const quoted = (s: string) => (ESCAPED.test(s) ? JSON.stringify(s).length : s.length + 2)
const MEMO = 256
const DEEP = 1000

export function toJSON(value: unknown, options: JSONOptions = {}): string | undefined {
  const max = options.max ?? MAX_STRING
  const space = options.space
  const gap =
    typeof space === "number"
      ? " ".repeat(Math.max(0, Math.min(10, Math.floor(space))))
      : typeof space === "string"
        ? space.slice(0, 10)
        : ""
  const textual = options.nonFinite === "text"
  let special = false
  const done = new Map<object, number | number[]>()
  const open = new Set<object>()
  const over = (n: number) => {
    if (n > max) throw new DefeatError(`JSON text is over the limit of ${max} characters`)
  }

  const measure = (v: unknown, key: string | number, level: number): number => {
    if (v !== null && typeof v === "object" && typeof (v as { toJSON?: unknown }).toJSON === "function")
      v = (v as { toJSON: (key: string) => unknown }).toJSON(String(key))
    switch (typeof v) {
      case "string":
        return quoted(v)
      case "number":
        if (Number.isFinite(v)) return String(v).length
        if (!textual) return 4
        special = true
        return String(v).length + 2
      case "boolean":
        return v ? 4 : 5
      case "bigint":
        special = true
        return v.toString().length + 2
      case "object":
        break
      default:
        return -1
    }
    if (v === null) return 4
    const known = done.get(v)
    if (known !== undefined) {
      const at = typeof known === "number" ? known : known[level]
      if (at !== undefined) return at
    }
    const deep = level >= DEEP
    if (deep) {
      if (open.has(v)) throw new TypeError("Converting circular structure to JSON")
      open.add(v)
    }
    const each = 1 + (gap ? 1 + gap.length * (level + 1) : 0)
    let length = 1 + (gap ? 1 + gap.length * level : 0)
    let items = 0
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const n = measure(v[i], i, level + 1)
        length += (n < 0 ? 4 : n) + each
        items++
        over(length)
      }
    } else {
      for (const k of Object.keys(v)) {
        const n = measure((v as Record<string, unknown>)[k], k, level + 1)
        if (n < 0) continue
        length += quoted(k) + 1 + (gap ? 1 : 0) + n + each
        items++
        over(length)
      }
    }
    if (!items) length = 2
    if (deep) open.delete(v)
    if (length >= MEMO)
      if (!gap) done.set(v, length)
      else {
        const byLevel = typeof known === "object" ? known : []
        byLevel[level] = length
        done.set(v, byLevel)
      }
    return length
  }
  const length = measure(value, "", 0)
  if (length < 0) return undefined
  over(length)
  const replacer = special
    ? (_: string, x: unknown) =>
        typeof x === "bigint" || (typeof x === "number" && !Number.isFinite(x)) ? String(x) : x
    : undefined
  return JSON.stringify(value, replacer, gap)
}

export function stringify(v: Value | undefined): string {
  switch (typeof v) {
    case "string":
      return v
    case "number":
    case "boolean":
    case "bigint":
      return String(v)
    case "object":
      return v === null ? "" : (toJSON(v) ?? "")
    default:
      return ""
  }
}

export function truthy(v: Value | undefined): boolean {
  return !(v === false || v === "false" || v === null || v === undefined || v === "" || v === 0)
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$|^[+-]?Infinity$/

export const numeric = (s: string): number | undefined => {
  const t = s.trim()
  return DECIMAL.test(t) ? Number(t) : undefined
}

export function looseEquals(a: Value, b: Value): boolean {
  if (typeof a === typeof b && (typeof a !== "object" || a === null)) return a === b
  if (typeof a === "number" && typeof b === "string") return numeric(b) === a
  if (typeof a === "string" && typeof b === "number") return numeric(a) === b
  return stringify(a) === stringify(b)
}

export function looseMatcher(v: Value, max = MAX_STRING): (item: Value) => boolean {
  let text: string | undefined
  let budget = max
  const forms = new Map<object, string>()
  return (x) => {
    if (typeof x === typeof v && (typeof x !== "object" || x === null)) return x === v
    if (typeof x === "number" && typeof v === "string") return numeric(v) === x
    if (typeof x === "string" && typeof v === "number") return numeric(x) === v
    text ??= stringify(v)
    if (typeof x !== "object" || x === null) return stringify(x) === text
    let form = forms.get(x)
    if (form === undefined) {
      form = stringify(x)
      budget -= form.length
      if (budget < 0) throw new DefeatError(`Comparing array items as text over the limit of ${max} characters`)
      forms.set(x, form)
    }
    return form === text
  }
}

export function uniqueItems(items: readonly Value[], max = MAX_STRING): Value[] {
  const strings = new Set<string>()
  const numbers = new Set<number>()
  const spelled = new Set<number>()
  const numberForms = new Set<string>()
  const otherForms = new Set<string>()
  const forms = new Map<object, string>()
  let budget = max
  const out: Value[] = []
  for (const x of items) {
    if (typeof x === "number") {
      const form = String(x)
      if ((!Number.isNaN(x) && numbers.has(x)) || spelled.has(x) || otherForms.has(form)) continue
      if (!Number.isNaN(x)) numbers.add(x)
      numberForms.add(form)
    } else if (typeof x === "string") {
      const n = numeric(x)
      if (strings.has(x) || (n !== undefined && numbers.has(n)) || otherForms.has(x)) continue
      strings.add(x)
      if (n !== undefined) spelled.add(n)
    } else {
      let form = typeof x === "object" && x !== null ? forms.get(x) : undefined
      if (form === undefined) {
        form = stringify(x)
        budget -= form.length
        if (budget < 0) throw new DefeatError(`Comparing array items as text over the limit of ${max} characters`)
        if (typeof x === "object" && x !== null) forms.set(x, form)
      }
      if (strings.has(form) || numberForms.has(form) || otherForms.has(form)) continue
      otherForms.add(form)
    }
    out.push(x)
  }
  return out
}

export function joinBounded(items: readonly Value[], sep: string, max = MAX_STRING): string {
  const parts: string[] = []
  let length = 0
  for (const [i, x] of items.entries()) {
    const part = stringify(x)
    length += part.length + (i ? sep.length : 0)
    if (length > max) throw new DefeatError(`Joined text is over the limit of ${max} characters`)
    parts.push(part)
  }
  return parts.join(sep)
}
