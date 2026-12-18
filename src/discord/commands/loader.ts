import { readdir, readFile } from "node:fs/promises"
import { basename, resolve } from "node:path"
import { locate } from "@/core"
import { importFresh } from "@/discord/commands/fresh"
import type { Command } from "@/discord/commands/prefix"

export interface Position {
  line: number
  col: number
  exact: boolean
}

const json = (s: string) => JSON.stringify(s).slice(1, -1)
const QUOTES: [string, (s: string) => string][] = [
  ['"', json],
  ["'", (s) => json(s).replaceAll('\\"', '"').replaceAll("'", "\\'")],
  ["`", (s) => s.replace(/[\\`]|\$\{/g, "\\$&")],
]

export const where = (text: string, code: string, offset: number): Position => {
  for (const [q, esc] of QUOTES) {
    const at = text.indexOf(q + esc(code) + q)
    if (at !== -1) return { ...locate(text, at + 1 + esc(code.slice(0, offset)).length), exact: true }
  }
  const base = text.indexOf(code)
  return base === -1 ? { ...locate(code, offset), exact: false } : { ...locate(text, base + offset), exact: true }
}

export const isCommandFile = (f: string) => /\.(m?js|ts|ds)$/.test(f) && !f.endsWith(".d.ts")

export async function loadCommandFile(path: string): Promise<Command[]> {
  if (path.endsWith(".ds"))
    return [{ name: basename(path, ".ds"), code: (await readFile(path, "utf8")).trimEnd(), path }]
  const mod = await importFresh<{ default?: Command | Command[] }>(path)
  if (!mod.default) throw new Error(`${path}: expected a default export with a command or an array of commands`)
  return [mod.default].flat().map((command) => ({ ...command, path }))
}

export async function loadCommands(dir: string): Promise<Command[]> {
  const files = (await readdir(dir, { recursive: true })).filter(isCommandFile).sort()
  const commands: Command[] = []
  for (const file of files) commands.push(...(await loadCommandFile(resolve(dir, file))))
  return commands
}
