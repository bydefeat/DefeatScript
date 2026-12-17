import { stringify, toJSON, type Value } from "@/core/runtime/value"
import { locate, type Span } from "@/core/syntax/ast"

export interface TraceEvent {
  run: string
  command: string
  file?: string
  id: number
  parent: number
  fn: "truncated" | (string & {})
  span: Span
  depth: number
  args: string[]
  result?: string
  error?: string
  signal?: "break" | "continue" | "return" | "stop"
  ms: number
}

export interface TraceOptions {
  emit: (event: TraceEvent) => void
  run?: string
  command?: string
  file?: string
  secrets?: string[]
}

export interface TraceRun {
  run: string
  command: string
  file?: string
  secrets: string[]
  calls: number
  truncated: boolean
}

export const traceLimits = { events: 5000, length: 200 }

export const traceRun = (options: Omit<TraceOptions, "emit"> = {}): TraceRun => ({
  run: options.run ?? crypto.randomUUID().slice(0, 8),
  command: options.command ?? "",
  file: options.file,
  secrets: (options.secrets ?? []).filter((s) => s.length >= 4),
  calls: 0,
  truncated: false,
})

export const traceText = (v: unknown, secrets: readonly string[]): string => {
  let s: string
  try {
    s = typeof v === "object" && v !== null ? (toJSON(v, { max: 20_000 }) ?? "") : stringify(v as Value)
  } catch {
    s = Array.isArray(v) ? `[${v.length} items]` : "{…}"
  }
  for (const secret of secrets) s = s.replaceAll(secret, "***")
  return s.length > traceLimits.length ? `${s.slice(0, traceLimits.length - 1)}…` : s
}

const SENSITIVE_HEADER = /^(proxy-)?authorization$/i

export const traceRedacts = (fn: string, args: readonly unknown[]): boolean =>
  fn === "$env" || (fn.startsWith("$http") && typeof args[0] === "string" && SENSITIVE_HEADER.test(args[0].trim()))

const ms = (n: number) => `${n < 10 ? n.toFixed(2) : Math.round(n)} ms`

export interface TraceTreeOptions {
  source?: (event: TraceEvent) => string | undefined
}

export function formatTrace(events: readonly TraceEvent[], options: TraceTreeOptions = {}): string {
  const first = events[0]
  if (!first) return ""
  const byId = new Map(events.map((e) => [e.id, e]))
  const children = new Map<number, TraceEvent[]>()
  for (const e of events) {
    const key = byId.has(e.parent) ? e.parent : 0
    const list = children.get(key) ?? []
    list.push(e)
    children.set(key, list)
  }
  for (const list of children.values()) list.sort((a, b) => a.id - b.id)
  const where = (e: TraceEvent) => {
    const source = options.source?.(e)
    const at = source === undefined ? undefined : locate(source, e.span.start)
    const place = at ? `${at.line}:${at.col}` : `offset ${e.span.start}`
    return e.file ? `${e.file} ${place}` : place
  }
  const total = events.filter((e) => e.fn !== "truncated" && !byId.has(e.parent)).reduce((sum, e) => sum + e.ms, 0)
  const lines = [
    `run ${first.run} · ${first.command || "script"}${first.file ? ` · ${first.file}` : ""} · ${ms(total)}`,
  ]
  const walk = (parent: number, indent: string) => {
    for (const e of children.get(parent) ?? []) {
      if (e.fn === "truncated") {
        lines.push(`${indent}… trace stopped after ${traceLimits.events} calls`)
        continue
      }
      const call = `${e.fn}${e.args.length ? `[${e.args.join(";")}]` : ""}`
      const head = `${indent}${call.length > 120 ? `${call.slice(0, 119)}…` : call}`
      const origin = e.error !== undefined && !(children.get(e.id) ?? []).some((c) => c.error !== undefined)
      if (e.error !== undefined) lines.push(`${head} ✗ ${e.error}${origin ? ` at ${where(e)}` : ""} (${ms(e.ms)})`)
      else if (e.signal) lines.push(`${head} ⇢ ${e.signal} (${ms(e.ms)})`)
      else lines.push(`${head} → ${JSON.stringify(e.result ?? "")} (${ms(e.ms)})`)
      walk(e.id, `${indent}  `)
    }
  }
  walk(0, "  ")
  return lines.join("\n")
}
