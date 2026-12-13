import { readdir, readFile, stat } from "node:fs/promises"
import { basename, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { type CheckOptions, check, DefeatError, locate, parse, Registry, stdlib } from "@/core"
import type { Command } from "@/discord/commands/prefix"
import { events } from "@/discord/events"
import { builtinModules } from "@/discord/modules"

export const registry = () => new Registry(...stdlib, ...builtinModules)

const isCommandFile = (f: string) => /\.(m?js|ts|ds)$/.test(f) && !f.endsWith(".d.ts")

export async function collect(targets: string[]): Promise<string[]> {
  const out: string[] = []
  for (const t of targets) {
    if ((await stat(t)).isDirectory())
      out.push(
        ...(await readdir(t, { recursive: true }))
          .filter(isCommandFile)
          .sort()
          .map((f) => resolve(t, f)),
      )
    else out.push(resolve(t))
  }
  return out
}

export interface Loaded {
  path: string
  text: string
  commands: Command[]
}

export async function load(path: string): Promise<Loaded> {
  const text = await readFile(path, "utf8")
  if (path.endsWith(".ds")) return { path, text, commands: [{ name: basename(path, ".ds"), code: text, path }] }
  const mod = (await import(pathToFileURL(path).href)) as { default?: Command | Command[] }
  if (!mod.default) throw new Error("expected a default export with a command or an array of commands")
  return { path, text, commands: [mod.default].flat() }
}

export interface Position {
  line: number
  col: number
  exact: boolean
}

export const where = (text: string, code: string, offset: number): Position => {
  const base = text.indexOf(code)
  return base === -1 ? { ...locate(code, offset), exact: false } : { ...locate(text, base + offset), exact: true }
}

export interface Diagnostic extends Position {
  path: string
  message: string
  command?: string
}

const strip = (message: string) => message.replace(/ \(at \d+:\d+\)$/, "")

export async function checkFiles(targets: string[], options: CheckOptions = {}) {
  const reg = registry()
  const errors: Diagnostic[] = []
  let commands = 0
  const files = await collect(targets)
  for (const path of files) {
    let file: Loaded
    try {
      file = await load(path)
    } catch (e) {
      errors.push({ path, line: 1, col: 1, exact: true, message: e instanceof Error ? e.message : String(e) })
      continue
    }
    for (const c of file.commands) {
      commands++
      const code = typeof c?.code === "string" ? c.code : ""
      const fail = (offset: number, message: string) =>
        errors.push({ path, ...where(file.text, code, offset), message, command: c?.name })
      if (typeof c?.code !== "string") fail(0, "command has no code")
      if (c?.type && !(c.type in events)) fail(0, `unknown command type "${c.type}"`)
      try {
        for (const e of check(parse(code), reg, code, options)) fail(e.span?.start ?? 0, strip(e.message))
      } catch (e) {
        if (!(e instanceof DefeatError)) throw e
        fail(e.span?.start ?? 0, strip(e.message))
      }
    }
  }
  return { files: files.length, commands, errors }
}
