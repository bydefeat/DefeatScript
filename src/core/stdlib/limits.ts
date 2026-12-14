import { DefeatError } from "@/core/syntax/ast"

/**
 * One function call is one step, so a single call must not be able to build something huge:
 * these caps keep one script from freezing or exhausting the whole process.
 */
export const MAX_STRING = 10_000_000
export const MAX_ARRAY = 1_000_000

/** `n` when it is a length a function may build, else a DefeatError naming the function. */
export const sized = (name: string, n: number, max = MAX_STRING): number => {
  if (!Number.isFinite(n)) throw new DefeatError(`${name}: length must be a finite number, got ${n}`)
  if (n > max) throw new DefeatError(`${name}: length ${n} is over the limit of ${max}`)
  return Math.max(0, Math.floor(n))
}
