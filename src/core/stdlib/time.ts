import { arg, defineFunction, defineModule, type Lazy } from "@/core/define"
import { type Ctx, Resources } from "@/core/runtime/run"
import { DefeatError } from "@/core/syntax/ast"

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  M: 2_592_000_000,
  y: 31_104_000_000,
}

export const parseDuration = (text: string): number => {
  const trimmed = text.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed)
  let total = 0
  let matched = ""
  for (const m of trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|M|y)/g)) {
    total += Number(m[1]) * (UNITS[m[2] as string] as number)
    matched += m[0]
  }
  if (!matched || matched.replace(/\s/g, "") !== trimmed.replace(/\s/g, "")) {
    throw new DefeatError(`Invalid duration "${text}", use e.g. 1500, 30s or 1h30m`)
  }
  return total
}

const delay = (text: string): number => {
  const ms = parseDuration(text)
  if (ms > 2_147_483_647) throw new DefeatError(`Duration "${text}" is longer than about 24.8 days`)
  return ms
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

const WORDS: [string, number][] = [
  ["year", UNITS.y as number],
  ["month", UNITS.M as number],
  ["week", UNITS.w as number],
  ["day", UNITS.d as number],
  ["hour", UNITS.h as number],
  ["minute", UNITS.m as number],
  ["second", 1000],
  ["millisecond", 1],
]

const settings = new WeakMap<Ctx, { timeZone?: string; calendar?: string }>()
const zone = (ctx: Ctx) => settings.get(ctx) ?? {}
const configure = (ctx: Ctx, patch: { timeZone?: string; calendar?: string }) => {
  settings.set(ctx, { ...zone(ctx), ...patch })
}

const now = (ctx: Ctx) => new Date(new Date().toLocaleString("en-US", { timeZone: zone(ctx).timeZone }))

const FORMATS: Record<string, "numeric" | "2-digit" | "long" | "short" | "narrow"> = {
  Numeric: "numeric",
  TwoDigit: "2-digit",
  Long: "long",
  Short: "short",
  Narrow: "narrow",
}
const BASIC = ["Numeric", "TwoDigit"]
const EXTENDED = Object.keys(FORMATS)

const part = (name: "day" | "month" | "year" | "hour" | "minute" | "second", formats: string[], number: boolean) =>
  defineFunction({
    name: `$${name}`,
    brackets: false,
    args: [arg.enum(formats).optional()],
    run: (ctx, format) => {
      const style = FORMATS[format ?? "Numeric"]
      const text = new Date().toLocaleString("en-US", { [name]: style, hourCycle: "h23", ...zone(ctx) })
      if (style === "2-digit") return text.padStart(2, "0")
      return number && style === "numeric" ? Number.parseInt(text, 10) : text
    },
  })

const STAMPS: Record<string, string> = {
  ShortTime: "t",
  MediumTime: "T",
  LongTime: "T",
  ShortDate: "d",
  LongDate: "D",
  LongDateShortTime: "f",
  ShortDateTime: "f",
  FullDateShortTime: "F",
  LongDateTime: "F",
  ShortDateShortTime: "s",
  ShortDateMediumTime: "S",
  RelativeTime: "R",
}

const DATES: Record<string, (d: Date, z: Intl.DateTimeFormatOptions) => string> = {
  LocaleDate: (d, z) => d.toLocaleDateString("en-US", z),
  LocaleTime: (d, z) => d.toLocaleTimeString("en-US", z),
  Locale: (d, z) => d.toLocaleString("en-US", z),
  Date: (d) => d.toDateString(),
  ISO: (d) => d.toISOString(),
  UTC: (d) => d.toUTCString(),
  Time: (d) => d.toTimeString(),
}

const CALENDARS = [
  "Buddhist",
  "Chinese",
  "Coptic",
  "Dangi",
  "Ethioaa",
  "Ethiopic",
  "Gregory",
  "Hebrew",
  "Indian",
  "Islamic",
  "IslamicUmalqura",
  "IslamicTbla",
  "IslamicCivil",
  "IslamicRgsa",
  "Iso8601",
  "Japanese",
  "Persian",
  "Roc",
]

const schedule = (kind: "timeout" | "interval") =>
  defineFunction({
    name: kind === "timeout" ? "$setTimeout" : "$setInterval",
    args: [arg.lazy(), arg.string().optional(), arg.string().optional()],
    run: (ctx, code: Lazy, time, name) => {
      const ms = time ? delay(time) : 0
      const timers = ctx.resources
      // a named timer replaces its namesake, so it only counts when the name is new
      if (timers.all.size >= Resources.limits.timers && !(name && timers.named[kind].has(name)))
        throw new DefeatError(`Too many timers running (limit ${Resources.limits.timers}); clear some first`)
      // the scope is the one where the timer was set ($loop's variable included), not wherever the
      // run that set it happens to be when it fires
      const scope = ctx.scope
      /** An interval's tick still running (it waits): the next one is skipped, ticks never pile up */
      let running = false
      const tick = async () => {
        const forget = () => {
          timers.all.delete(id)
          if (name && timers.named[kind].get(name) === id) timers.named[kind].delete(name)
        }
        // the owner went away; the run that started the timer running out of time does not end it
        if (ctx.cancelled) {
          clearTimeout(id)
          return forget()
        }
        if (kind === "timeout") forget()
        if (running) return
        running = true
        // every tick gets a fresh context: its own step budget and scope, no interleaving with other ticks
        const forked = ctx.fork({ scope, detached: true })
        await Promise.resolve()
          .then(() => code(forked))
          .catch((e) => ctx.onError?.(e))
          .finally(() => {
            running = false
          })
      }
      const id = kind === "timeout" ? setTimeout(tick, ms) : setInterval(tick, Math.max(ms, 10))
      timers.all.add(id)
      if (name) {
        timers.clear(kind, name)
        timers.named[kind].set(name, id)
      }
    },
  })

const clear = (ctx: Ctx, kind: "timeout" | "interval", name?: string) => ctx.resources.clear(kind, name)

export default defineModule({
  name: "time",
  functions: [
    defineFunction({ name: "$now", run: () => Date.now() }),
    defineFunction({ name: "$getTimestamp", run: () => Date.now() }),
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
          // a run that is already over does not wait out the whole duration first
          if (signal?.aborted || ctx.remaining() <= 0) return reject(new DefeatError("Run aborted"))
          const ms = delay(duration)
          // counted while it waits: thousands of $async each waiting an hour would hold their contexts
          const release = ctx.resources.hold("$wait")
          const abort = () => {
            clearTimeout(timer)
            release()
            reject(new DefeatError("Run aborted"))
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort)
            release()
            resolve("")
          }, ms)
          signal?.addEventListener("abort", abort, { once: true })
        }),
    }),
    defineFunction({ name: "$duration", args: [arg.string()], run: (_ctx, text) => parseDuration(text) }),
    defineFunction({ name: "$formatDuration", args: [arg.number()], run: (_ctx, ms) => formatDuration(ms) }),
    defineFunction({
      name: "$parseString",
      args: [arg.string()],
      run: (_ctx, text) => {
        try {
          return parseDuration(text)
        } catch {
          return 0
        }
      },
    }),
    defineFunction({
      name: "$parseMS",
      args: [arg.number(), arg.number().optional(), arg.string().optional(), arg.bool().optional()],
      run: (_ctx, ms, limit, separator, and) => {
        const parts: string[] = []
        let rest = Math.max(0, Math.floor(ms))
        for (const [word, size] of WORDS) {
          const n = Math.floor(rest / size)
          rest %= size
          if (n) parts.push(`${n} ${word}${n === 1 ? "" : "s"}`)
        }
        const used = parts.slice(0, limit || undefined)
        const last = and && used.length > 1 ? used.pop() : undefined
        return used.join(separator || " ") + (last ? ` and ${last}` : "")
      },
    }),
    defineFunction({
      name: "$parseDigital",
      args: [arg.number()],
      run: (_ctx, ms) => {
        const abs = Math.abs(ms)
        const text = [abs / 3_600_000, (abs % 3_600_000) / 60_000, (abs % 60_000) / 1000]
          .map((n) => String(Math.floor(n)).padStart(2, "0"))
          .join(":")
        return ms < 0 ? `-${text}` : text
      },
    }),
    defineFunction({
      name: "$unparseDigital",
      args: [arg.string()],
      run: (_ctx, text) => {
        const m = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d)$/.exec(text.trim())
        return m ? Number(m[1] ?? 0) * 3_600_000 + Number(m[2]) * 60_000 + Number(m[3]) * 1000 : 0
      },
    }),
    defineFunction({
      name: "$parseDate",
      args: [arg.number(), arg.enum(Object.keys(DATES))],
      run: (ctx, ms, type) => (DATES[type] as (typeof DATES)[string])(new Date(ms), zone(ctx)),
    }),
    defineFunction({
      name: "$unparseDate",
      args: [arg.string()],
      run: (_ctx, text) => {
        const n = Number(text)
        const t = new Date(text.trim() !== "" && !Number.isNaN(n) ? n : text).getTime()
        if (Number.isNaN(t)) throw new DefeatError(`$unparseDate: invalid date "${text}"`)
        return t
      },
    }),
    defineFunction({
      name: "$discordTimestamp",
      args: [arg.string(), arg.enum(Object.keys(STAMPS))],
      run: (_ctx, time, style) => `<t:${Math.floor(parseDuration(time) / 1000)}:${STAMPS[style]}>`,
    }),
    part("day", BASIC, false),
    part("month", EXTENDED, false),
    part("year", BASIC, true),
    part("hour", BASIC, true),
    part("minute", BASIC, true),
    part("second", BASIC, true),
    defineFunction({
      name: "$weekday",
      brackets: false,
      args: [arg.enum(EXTENDED).optional()],
      run: (ctx, format) => {
        const style = FORMATS[format ?? "Numeric"]
        if (style === "numeric" || style === "2-digit") return now(ctx).getDay()
        return new Date().toLocaleString("en-US", { weekday: style, ...zone(ctx) })
      },
    }),
    defineFunction({ name: "$week", run: (ctx) => Math.floor((now(ctx).getDate() - 1) / 7) }),
    defineFunction({
      name: "$calendarDay",
      run: (ctx) => {
        const d = now(ctx)
        return Math.floor((d.getTime() - new Date(d.getFullYear(), 0, 1).getTime()) / 86_400_000) + 1
      },
    }),
    defineFunction({
      name: "$calendarWeek",
      run: (ctx) => {
        const d = now(ctx)
        if (zone(ctx).calendar === "iso8601") {
          const t = new Date(d)
          t.setDate(t.getDate() - ((d.getDay() + 6) % 7) + 3)
          const thursday = t.getTime()
          t.setMonth(0, 1)
          if (t.getDay() !== 4) t.setMonth(0, 1 + ((4 - t.getDay() + 7) % 7))
          return 1 + Math.ceil((thursday - t.getTime()) / 604_800_000)
        }
        const start = new Date(d.getFullYear(), 0, 1)
        return Math.ceil(((d.getTime() - start.getTime()) / 86_400_000 + start.getDay() + 1) / 7)
      },
    }),
    defineFunction({
      name: "$setTimezone",
      args: [arg.string()],
      run: (ctx, timeZone) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone })
        } catch {
          throw new DefeatError(`$setTimezone: unknown timezone "${timeZone}"`)
        }
        configure(ctx, { timeZone })
      },
    }),
    defineFunction({
      name: "$setCalendar",
      args: [arg.enum(CALENDARS)],
      run: (ctx, type) => configure(ctx, { calendar: type.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase() }),
    }),
    schedule("timeout"),
    schedule("interval"),
    defineFunction({ name: "$clearTimeout", args: [arg.string()], run: (ctx, name) => clear(ctx, "timeout", name) }),
    defineFunction({ name: "$clearInterval", args: [arg.string()], run: (ctx, name) => clear(ctx, "interval", name) }),
  ],
})
