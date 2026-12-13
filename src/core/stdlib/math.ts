import { arg, defineFunction, defineModule } from "@/core/define"
import { DefeatError } from "@/core/syntax/ast"

const fold = (name: string, fn: (a: number, b: number) => number) =>
  defineFunction({ name, args: [arg.number().rest()], run: (_ctx, nums) => nums.reduce(fn) })

const bigFold = (name: string, fn: (a: bigint, b: bigint) => bigint) =>
  defineFunction({
    name,
    args: [arg.string().rest()],
    run: (_ctx, values) =>
      values
        .map((v) => {
          try {
            return BigInt(v)
          } catch {
            throw new DefeatError(`${name} expects integers, got "${v}"`)
          }
        })
        .reduce(fn),
  })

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
        if (/[^0-9%\-+./*\s()<>]/.test(expr)) return
        try {
          const r: unknown = Function(`"use strict";return (${expr})`)()
          return typeof r === "number" || typeof r === "boolean" ? r : undefined
        } catch {
          return
        }
      },
    }),
  ],
})
