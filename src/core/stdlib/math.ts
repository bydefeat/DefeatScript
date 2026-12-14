import { arg, defineFunction, defineModule } from "@/core/define"
import { MAX_BIGINT_DIGITS } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

const fold = (name: string, fn: (a: number, b: number) => number) =>
  defineFunction({
    name,
    args: [arg.number().rest()],
    run: (_ctx, nums) => {
      if (!nums.length) throw new DefeatError(`${name} needs at least one number`)
      return nums.reduce(fn)
    },
  })

/** About 24,000 decimal digits: past this, products and their text take seconds, in one step */
const BIGINT_HEX = MAX_BIGINT_DIGITS

const bigFold = (name: string, fn: (a: bigint, b: bigint) => bigint) =>
  defineFunction({
    name,
    args: [arg.string().rest()],
    run: (_ctx, values) =>
      values
        .map((v) => {
          if (v.length > BIGINT_HEX) throw new DefeatError(`${name}: a number of ${v.length} digits is too large`)
          try {
            return BigInt(v)
          } catch {
            throw new DefeatError(`${name} expects integers, got "${v}"`)
          }
        })
        .reduce((a, b) => {
          const r = fn(a, b)
          if (r.toString(16).length > BIGINT_HEX) throw new DefeatError(`${name}: the result is too large`)
          return r
        }),
  })

const ops: Record<string, [number, (a: number, b: number) => number | boolean]> = {
  "<": [0, (a, b) => a < b],
  ">": [0, (a, b) => a > b],
  "+": [1, (a, b) => a + b],
  "-": [1, (a, b) => a - b],
  "*": [2, (a, b) => a * b],
  "/": [2, (a, b) => a / b],
  "%": [2, (a, b) => a % b],
  "**": [3, (a, b) => a ** b],
}

const arithmetic = (expr: string): number | boolean => {
  const tokens = expr.match(/\*\*|\d*\.?\d+(?:e[+-]?\d+)?|[-+*/%()<>]|\S/gi) ?? []
  let i = 0
  const atom = (): number => {
    const t = tokens[i++]
    if (t === "-") return -atom()
    if (t === "+") return atom()
    if (t === "(") {
      const v = binary(0)
      if (tokens[i++] !== ")") throw new Error("expected )")
      return Number(v)
    }
    if (t === undefined || !/^[\d.]/.test(t)) throw new Error(`unexpected ${t}`)
    return Number(t)
  }
  const binary = (min: number): number | boolean => {
    let left: number | boolean = atom()
    for (let op = ops[tokens[i] ?? ""]; op && op[0] >= min; op = ops[tokens[i] ?? ""]) {
      i++
      const right = binary(op[0] === 3 ? 3 : op[0] + 1)
      left = op[1](Number(left), Number(right))
    }
    return left
  }
  const result = binary(0)
  if (i !== tokens.length) throw new Error("unexpected input")
  return result
}

const unary = (name: string, fn: (n: number) => number) =>
  defineFunction({ name, args: [arg.number()], run: (_ctx, n) => fn(n) })

export default defineModule({
  name: "math",
  functions: [
    fold("$sum", (a, b) => a + b),
    fold("$sub", (a, b) => a - b),
    fold("$multi", (a, b) => a * b),
    fold("$divide", (a, b) => a / b),
    fold("$modulo", (a, b) => a % b),
    fold("$pow", (a, b) => a ** b),
    fold("$min", (a, b) => Math.min(a, b)),
    fold("$max", (a, b) => Math.max(a, b)),
    bigFold("$bigintSum", (a, b) => a + b),
    bigFold("$bigintSub", (a, b) => a - b),
    bigFold("$bigintMulti", (a, b) => a * b),
    bigFold("$bigintDivide", (a, b) => a / b),
    unary("$sqrt", Math.sqrt),
    unary("$abs", Math.abs),
    unary("$floor", Math.floor),
    unary("$ceil", Math.ceil),
    unary("$trunc", Math.trunc),
    unary("$sign", Math.sign),
    unary("$logn", Math.log),
    defineFunction({ name: "$pi", run: () => Math.PI }),
    defineFunction({
      name: "$round",
      args: [arg.number(), arg.number().optional()],
      run: (_ctx, n, decimals = 0) => {
        const f = 10 ** decimals
        return Math.round(n * f) / f
      },
    }),
    defineFunction({
      name: "$base",
      args: [arg.string(), arg.number(), arg.number().optional()],
      run: (_ctx, n, to, from = 10) => parseInt(n, from).toString(to),
    }),
    defineFunction({
      name: "$math",
      args: [arg.string()],
      run: (_ctx, expr) => {
        try {
          return arithmetic(expr)
        } catch {
          return
        }
      },
    }),
  ],
})
