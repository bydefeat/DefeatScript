import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { isAbsolute, relative, resolve } from "node:path"
import process from "node:process"
import { formatTrace, type TraceEvent } from "@/core"

export interface TraceReportOptions {
  last?: boolean
  command?: string
  cwd?: string
}

const isEvent = (e: unknown): e is TraceEvent => {
  const x = e as Partial<TraceEvent> | null
  return (
    typeof x === "object" &&
    x !== null &&
    typeof x.run === "string" &&
    typeof x.id === "number" &&
    typeof x.fn === "string" &&
    typeof x.span?.start === "number"
  )
}

export function parseTrace(text: string): TraceEvent[] {
  const out: TraceEvent[] = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    try {
      const e: unknown = JSON.parse(line)
      if (isEvent(e)) out.push({ ...e, args: Array.isArray(e.args) ? e.args : [], ms: Number(e.ms) || 0 })
    } catch {}
  }
  return out
}

export async function traceReport(path: string, options: TraceReportOptions = {}): Promise<string | undefined> {
  const cwd = options.cwd ?? process.cwd()
  let text: string
  try {
    text = await readFile(resolve(cwd, path), "utf8")
  } catch {
    return undefined
  }
  const events = parseTrace(text).filter((e) => !options.command || e.command === options.command)
  const runs = new Map<string, TraceEvent[]>()
  for (const e of events) {
    const list = runs.get(e.run) ?? []
    list.push(e)
    runs.set(e.run, list)
  }
  const last = events.at(-1)?.run
  const chosen = options.last ? (last === undefined ? [] : [runs.get(last) as TraceEvent[]]) : [...runs.values()]
  const sources = new Map<string, string | undefined>()
  const source = (e: TraceEvent) => {
    if (!e.file?.endsWith(".ds")) return undefined
    const file = resolve(cwd, e.file)
    if (!sources.has(file))
      try {
        sources.set(file, readFileSync(file, "utf8"))
      } catch {
        sources.set(file, undefined)
      }
    return sources.get(file)
  }
  const shown = (e: TraceEvent): TraceEvent =>
    e.file && isAbsolute(e.file) ? { ...e, file: relative(cwd, e.file).replaceAll("\\", "/") || e.file } : e
  return chosen.map((list) => formatTrace(list.map(shown), { source })).join("\n\n")
}
