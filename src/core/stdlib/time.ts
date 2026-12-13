import { arg, defineFunction, defineModule } from "@/core/define"
import { DefeatError } from "@/core/syntax/ast"

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

export const parseDuration = (text: string): number => {
  const trimmed = text.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed)
  let total = 0
  let matched = ""
  for (const m of trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)/g)) {
    total += Number(m[1]) * (UNITS[m[2] as string] as number)
    matched += m[0]
  }
  if (!matched || matched.replace(/\s/g, "") !== trimmed.replace(/\s/g, "")) {
    throw new DefeatError(`Invalid duration "${text}", use e.g. 1500, 30s or 1h30m`)
  }
  return total
}

export const formatDuration = (ms: number): string => {
  const parts: string[] = []
  let rest = Math.max(0, Math.floor(ms))
  for (const unit of ["w", "d", "h", "m", "s"]) {
    const size = UNITS[unit] as number
    const n = Math.floor(rest / size)
    if (n) parts.push(`${n}${unit}`)
    rest %= size
  }
  if (rest || parts.length === 0) parts.push(`${rest}ms`)
  return parts.join(" ")
}

export default defineModule({
  name: "time",
  functions: [
    defineFunction({ name: "$now", run: () => Date.now() }),
    defineFunction({
      name: "$executionTime",
      run: (ctx) => Math.round((performance.now() - ctx.started) * 1000) / 1000,
    }),
    defineFunction({
      name: "$wait",
      args: [arg.string()],
      run: (ctx, duration) =>
        new Promise<string>((resolve, reject) => {
          const signal = ctx.limits.signal
          const timer = setTimeout(() => resolve(""), parseDuration(duration))
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer)
              reject(new DefeatError("Run aborted"))
            },
            { once: true },
          )
        }),
    }),
    defineFunction({ name: "$duration", args: [arg.string()], run: (_ctx, text) => parseDuration(text) }),
    defineFunction({ name: "$formatDuration", args: [arg.number()], run: (_ctx, ms) => formatDuration(ms) }),
  ],
})
