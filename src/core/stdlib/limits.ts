import { DefeatError } from "@/core/syntax/ast"

export const MAX_STRING = 10_000_000
export const MAX_ARRAY = 1_000_000
export const MAX_BIGINT_DIGITS = 20_000

export const sized = (name: string, n: number, max = MAX_STRING): number => {
  if (!Number.isFinite(n)) throw new DefeatError(`${name}: length must be a finite number, got ${n}`)
  if (n > max) throw new DefeatError(`${name}: length ${n} is over the limit of ${max}`)
  return Math.max(0, Math.floor(n))
}

export const capped = <T>(name: string, a: T[]): T[] => {
  if (a.length > MAX_ARRAY)
    throw new DefeatError(`${name}: an array of ${a.length} items is over the limit of ${MAX_ARRAY}`)
  return a
}

export const TOO_LONG = "replacement result too long"

export function boundedReplace(
  text: string,
  pattern: string | RegExp,
  replacement: string,
  literal: boolean,
  amount: number | undefined | null,
  max: number,
): string {
  const limited = typeof amount === "number" && amount >= 0
  let plain = 0
  let whole = 0
  let before = 0
  let after = 0
  const numbered = new Map<number, number>()
  const named = new Map<string, number>()
  let parsed = false
  const parse = (groups: number, hasNames: boolean) => {
    parsed = true
    if (literal || limited) {
      plain = replacement.length
      return
    }
    let last = 0
    for (let i = replacement.indexOf("$"); i !== -1 && i < replacement.length - 1; i = replacement.indexOf("$", i)) {
      const next = replacement.charAt(i + 1)
      let used = 0
      if (next === "$") {
        plain++
        used = 2
      } else if (next === "&") {
        whole++
        used = 2
      } else if (next === "`") {
        before++
        used = 2
      } else if (next === "'") {
        after++
        used = 2
      } else if (next >= "0" && next <= "9") {
        const two = replacement.charAt(i + 2)
        let digits = two >= "0" && two <= "9" ? 2 : 1
        let index = Number(replacement.slice(i + 1, i + 1 + digits))
        if (index > groups && digits === 2) {
          digits = 1
          index = Number(next)
        }
        if (index >= 1 && index <= groups) {
          numbered.set(index, (numbered.get(index) ?? 0) + 1)
          used = 1 + digits
        }
      } else if (next === "<" && hasNames) {
        const end = replacement.indexOf(">", i + 2)
        if (end !== -1) {
          const name = replacement.slice(i + 2, end)
          named.set(name, (named.get(name) ?? 0) + 1)
          used = end + 1 - i
        }
      }
      if (!used) {
        i++
        continue
      }
      plain += i - last
      last = i + used
      i = last
    }
    plain += replacement.length - last
  }
  let length = text.length
  let count = 0
  const measure = (match: string, ...rest: unknown[]): string => {
    if (limited && ++count > (amount as number)) return ""
    const hasNames = typeof rest[rest.length - 1] !== "string"
    const at = rest.length - (hasNames ? 3 : 2)
    if (!parsed) parse(at, hasNames)
    const position = rest[at] as number
    let size = plain + whole * match.length + before * position + after * (text.length - position - match.length)
    for (const [index, times] of numbered) {
      const group = rest[index - 1]
      if (typeof group === "string") size += times * group.length
    }
    if (named.size) {
      const groups = rest[rest.length - 1] as Record<string, unknown>
      for (const [name, times] of named) {
        const group = groups[name]
        if (group !== undefined) size += times * String(group).length
      }
    }
    length += size - match.length
    if (length > max) throw new Error("replacement result too long")
    return ""
  }
  const run = (fn: string | ((match: string) => string)): string => {
    if (typeof pattern === "string")
      return typeof fn === "string" ? text.replaceAll(pattern, fn) : text.replaceAll(pattern, fn)
    pattern.lastIndex = 0
    return typeof fn === "string" ? text.replace(pattern, fn) : text.replace(pattern, fn)
  }
  run(measure)
  if (!limited && !literal) return run(replacement)
  let replaced = 0
  return run((match) => (!limited || ++replaced <= (amount as number) ? replacement : match))
}

export const replaceBounded = (
  name: string,
  text: string,
  pattern: string | RegExp,
  replacement: string,
  literal: boolean,
  amount?: number,
  max = MAX_STRING,
): string => {
  try {
    return boundedReplace(text, pattern, replacement, literal, amount, max)
  } catch (e) {
    if (e instanceof Error && e.message === TOO_LONG) throw tooLong(name, max)
    throw e
  }
}

export const tooLong = (name: string, max = MAX_STRING) =>
  new DefeatError(`${name}: the result would be over the size limit of ${max} characters`)
