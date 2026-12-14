import { MAX_STRING } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

export type Value = string | number | boolean | bigint | null | readonly Value[] | { readonly [key: string]: Value }

export interface JSONOptions {
  /** Indentation, as JSON.stringify's `space` */
  space?: string | number
  /** Longest text it may build, in characters: past it, a DefeatError instead of the text */
  max?: number
  /** NaN and Infinity as their text in quotes ("text"), or as null like JSON.stringify ("null", the default) */
  nonFinite?: "null" | "text"
}

/** Characters JSON must escape: quote, backslash, control characters and lone surrogates */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what JSON escapes
const ESCAPED = /["\\\u0000-\u001f\ud800-\udfff]/
/** Length of a text written as a JSON string */
const quoted = (s: string) => (ESCAPED.test(s) ? JSON.stringify(s).length : s.length + 2)
/** Arrays and objects with at least this much text are measured once however often they occur */
const MEMO = 256
/** Nesting from which toJSON looks for cycles */
const DEEP = 1000

/**
 * JSON.stringify, with bigints as their digits in quotes, that refuses with a DefeatError, before
 * building anything, a text over `max` characters. A value can hold the same array many times over
 * (each level of `$array[$get[x];$get[x]]` doubles it), or one long text a million times, so its text
 * can be far larger than the value in memory. The exact length is worked out first, each array and
 * object measured once however often it occurs, stopping as soon as it passes `max`; only then does
 * JSON.stringify write it.
 */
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
  /** whether JSON.stringify needs the replacer (bigints, or NaN and Infinity as text) */
  let special = false
  // the length of each array and object of some size, by its indentation level (one number without a
  // gap): small ones are measured again where they occur, which keeps common data fast
  const done = new Map<object, number | number[]>()
  // only nesting this deep is checked for cycles, which plain data never has
  const open = new Set<object>()
  const over = (n: number) => {
    if (n > max) throw new DefeatError(`JSON text is over the limit of ${max} characters`)
  }

  /** The length of v's JSON text, or -1 where JSON.stringify leaves it out (undefined, functions) */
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
    // each item: its separator (a comma, and a newline and indentation with a gap), then itself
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
    // [] or {} when empty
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

/** Decimal notation only: no hex, binary or octal prefixes, no empty text */
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$|^[+-]?Infinity$/

/**
 * The number a text spells in decimal (" 1.50", "007", "+5", "1e3"), or undefined when it is not one.
 * "0x10" and "0b10000" are not 16: they spell it in another base.
 */
export const numeric = (s: string): number | undefined => {
  const t = s.trim()
  return DECIMAL.test(t) ? Number(t) : undefined
}

export function looseEquals(a: Value, b: Value): boolean {
  if (typeof a === typeof b && (typeof a !== "object" || a === null)) return a === b
  // a number literal and the same text read back from a variable are one value: 1.50 == "1.50"
  if (typeof a === "number" && typeof b === "string") return numeric(b) === a
  if (typeof a === "string" && typeof b === "number") return numeric(a) === b
  return stringify(a) === stringify(b)
}

/**
 * looseEquals(item, v) for many items: stringifies v once, and refuses past `max` characters of item
 * text in all, so an array of a million references to one big object cannot take minutes.
 */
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
      // only arrays and objects are written out to be compared
      form = stringify(x)
      budget -= form.length
      if (budget < 0) throw new DefeatError(`Comparing array items as text over the limit of ${max} characters`)
      forms.set(x, form)
    }
    return form === text
  }
}

/**
 * The items no earlier kept item is looseEquals to, in order: what $arrayIncludes would call new.
 * looseEquals compares a number with a text by the number the text spells, and everything else by its
 * text (stringify), so each kind of comparison has its own set.
 */
export function uniqueItems(items: readonly Value[], max = MAX_STRING): Value[] {
  const strings = new Set<string>()
  const numbers = new Set<number>()
  /** numbers the kept texts spell */
  const spelled = new Set<number>()
  /** stringify of kept numbers */
  const numberForms = new Set<string>()
  /** stringify of kept items that are neither numbers nor texts */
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

/** Items stringified and joined with `sep`, refusing as soon as the text passes `max` characters. */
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
