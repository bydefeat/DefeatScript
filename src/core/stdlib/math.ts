import { arg, defineFunction, defineModule } from "@/core/define"

const fold = (name: string, fn: (a: number, b: number) => number) =>
  defineFunction({
    name,
    args: [arg.number(), arg.number().rest()],
    run: (_ctx, first, rest) => rest.reduce(fn, first),
  })

const unary = (name: string, fn: (n: number) => number) =>
  defineFunction({ name, args: [arg.number()], run: (_ctx, n) => fn(n) })

export default defineModule({
  name: "math",
  functions: [
    defineFunction({
      name: "$sum",
      args: [arg.number().rest()],
      run: (_ctx, nums) => nums.reduce((a, b) => a + b, 0),
    }),
    fold("$sub", (a, b) => a - b),
    fold("$multi", (a, b) => a * b),
    fold("$divide", (a, b) => a / b),
    fold("$modulo", (a, b) => a % b),
    fold("$pow", (a, b) => a ** b),
    fold("$min", (a, b) => Math.min(a, b)),
    fold("$max", (a, b) => Math.max(a, b)),
    unary("$sqrt", Math.sqrt),
    unary("$abs", Math.abs),
    unary("$floor", Math.floor),
    unary("$ceil", Math.ceil),
    unary("$trunc", Math.trunc),
    defineFunction({
      name: "$round",
      args: [arg.number(), arg.number().optional()],
      run: (_ctx, n, decimals = 0) => {
        const f = 10 ** decimals
        return Math.round(n * f) / f
      },
    }),
    defineFunction({
      name: "$randomNumber",
      args: [arg.number(), arg.number()],
      run: (_ctx, min, max) => {
        const lo = Math.ceil(Math.min(min, max))
        const hi = Math.floor(Math.max(min, max))
        return lo + Math.floor(Math.random() * (hi - lo + 1))
      },
    }),
    defineFunction({ name: "$isNumber", args: [arg.any()], run: (_ctx, v) => v !== "" && !Number.isNaN(Number(v)) }),
  ],
})
