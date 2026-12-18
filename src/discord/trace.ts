import { Buffer } from "node:buffer"
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import process from "node:process"
import type { TraceEvent } from "@/core"

export interface TraceSettings {
  commands?: string[]
  file?: string
  console?: boolean
  sink?: (event: TraceEvent) => void
}

export const traceFiles = { maxBytes: 10 * 1024 * 1024, path: ".defeat/trace.jsonl" }

class TraceFile {
  private lines: string[] = []
  private size = -1
  private failed = false
  readonly path: string

  constructor(path: string) {
    this.path = path
  }

  write(event: TraceEvent): void {
    if (!this.lines.length) queueMicrotask(() => this.flush())
    this.lines.push(`${JSON.stringify(event)}\n`)
  }

  flush(): void {
    if (!this.lines.length) return
    const chunk = this.lines.join("")
    this.lines = []
    try {
      if (this.size < 0) {
        mkdirSync(dirname(this.path), { recursive: true })
        this.size = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0
      }
      const bytes = Buffer.byteLength(chunk)
      if (this.size > 0 && this.size + bytes > traceFiles.maxBytes) {
        renameSync(this.path, `${this.path}.1`)
        this.size = 0
      }
      appendFileSync(this.path, chunk)
      this.size += bytes
    } catch (e) {
      this.size = -1
      if (this.failed) return
      this.failed = true
      console.error(`DefeatScript: cannot write the trace to ${this.path}: ${e instanceof Error ? e.message : e}`)
    }
  }
}

export interface Tracer {
  wants: (command: string, type: string) => boolean
  emit: (event: TraceEvent) => void
  console: boolean
  flush: () => void
}

const ALL = new Set(["*", "1", "true"])

export const readEnv = (name: string): string | undefined => {
  try {
    return process.env[name]?.trim()
  } catch {
    return undefined
  }
}

const settingsFrom = (option: boolean | TraceSettings | undefined): TraceSettings | undefined => {
  if (option === true) return {}
  if (option === false) return undefined
  if (option) return option
  const env = readEnv("DEFEAT_TRACE")
  if (!env || env === "0" || env.toLowerCase() === "false") return undefined
  const commands = env.split(",").map((s) => s.trim())
  return {
    commands: commands.some((c) => ALL.has(c.toLowerCase())) ? undefined : commands.filter(Boolean),
    file: readEnv("DEFEAT_TRACE_FILE") || traceFiles.path,
  }
}

export const createTracer = (option: boolean | TraceSettings | undefined): Tracer | undefined => {
  const settings = settingsFrom(option)
  if (!settings) return undefined
  const path = settings.file ?? (settings.console || settings.sink ? undefined : traceFiles.path)
  const file = path === undefined ? undefined : new TraceFile(resolve(process.cwd(), path))
  const sink = settings.sink
  const only = settings.commands && new Set(settings.commands)
  return {
    wants: (command, type) => !only || only.has(command) || only.has(type),
    emit: (event) => {
      file?.write(event)
      sink?.(event)
    },
    console: !!settings.console,
    flush: () => file?.flush(),
  }
}
