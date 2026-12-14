import { arg, defineFunction, defineModule } from "@/core/define"
import { MAX_BIGINT_DIGITS } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 })

const numeric = (s: string) => s !== "" && !Number.isNaN(Number(s))

const separate = (n: number | bigint, sep?: string) => {
  const t = n.toLocaleString("en-US")
  return sep ? t.replace(/[^0-9.-]/g, sep) : t
}

const ordinal = (n: number) => {
  const tens = Math.abs(n) % 100
  const ones = Math.abs(n) % 10
  if (tens < 11 || tens > 13) {
    if (ones === 1) return `${n}st`
    if (ones === 2) return `${n}nd`
    if (ones === 3) return `${n}rd`
  }
  return `${n}th`
}

export default defineModule({
  name: "number",
  functions: [
    defineFunction({ name: "$isNumber", args: [arg.string()], run: (_ctx, s) => numeric(s) }),
    defineFunction({
      name: "$isInteger",
      args: [arg.string()],
      run: (_ctx, s) => numeric(s) && Number.isInteger(Number(s)),
    }),
    defineFunction({
      name: "$isFloat",
      args: [arg.string()],
      run: (_ctx, s) => numeric(s) && Number(s) % 1 !== 0,
    }),
    defineFunction({
      name: "$inRange",
      args: [arg.number(), arg.number().optional(), arg.number().optional()],
      run: (_ctx, n, min, max) => min !== undefined && max !== undefined && n >= min && n <= max,
    }),
    defineFunction({ name: "$maxSafeInteger", run: () => Number.MAX_SAFE_INTEGER }),
    defineFunction({ name: "$minSafeInteger", run: () => Number.MIN_SAFE_INTEGER }),
    defineFunction({ name: "$abbreviateNumber", args: [arg.number()], run: (_ctx, n) => compact.format(n) }),
    defineFunction({ name: "$ordinal", args: [arg.number()], run: (_ctx, n) => ordinal(n) }),
    defineFunction({
      name: "$hexToInt",
      args: [arg.string()],
      run: (_ctx, hex) => parseInt(hex.replace("#", ""), 16),
    }),
    defineFunction({
      name: "$intToHex",
      args: [arg.number()],
      run: (_ctx, n) => (n < 0 ? `-${(-n).toString(16).padStart(6, "0")}` : n.toString(16).padStart(6, "0")),
    }),
    defineFunction({
      name: "$parseInt",
      args: [arg.string(), arg.number().optional()],
      run: (_ctx, s, radix) => parseInt(s, radix),
    }),
    defineFunction({
      name: "$average",
      args: [arg.string(), arg.string()],
      run: (_ctx, sep, values) => {
        const nums = values.split(sep).map(Number)
        return nums.reduce((a, b) => a + b, 0) / nums.length
      },
    }),
    defineFunction({
      name: "$separateNumber",
      args: [arg.number(), arg.string().optional()],
      run: (_ctx, n, sep) => separate(n, sep),
    }),
    defineFunction({
      name: "$separateBigint",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, n, sep) => {
        // reading and formatting a number of millions of digits takes seconds, in one step
        if (n.length > MAX_BIGINT_DIGITS)
          throw new DefeatError(`$separateBigint: a number of ${n.length} digits is too large`)
        let big: bigint
        try {
          big = BigInt(n)
        } catch {
          throw new DefeatError(`$separateBigint expects an integer, got "${n}"`)
        }
        return separate(big, sep)
      },
    }),
    defineFunction({
      name: "$randomNumber",
      args: [arg.number(), arg.number().optional(), arg.bool().optional()],
      run: (_ctx, min, max, decimals) => {
        const n = max !== undefined ? Math.random() * (max - min) + min : Math.random() * min
        return decimals ? n : Math.floor(n)
      },
    }),
  ],
})
