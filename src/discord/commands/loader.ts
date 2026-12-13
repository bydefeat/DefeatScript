import { readdir, readFile } from "node:fs/promises"
import { basename, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { Command } from "@/discord/commands/prefix"

export async function loadCommands(dir: string): Promise<Command[]> {
  const files = (await readdir(dir, { recursive: true }))
    .filter((f) => /\.(m?js|ts|ds)$/.test(f) && !f.endsWith(".d.ts"))
    .sort()
  const commands: Command[] = []
  for (const file of files) {
    const path = resolve(dir, file)
    if (path.endsWith(".ds")) {
      commands.push({ name: basename(path, ".ds"), code: (await readFile(path, "utf8")).trimEnd(), path })
      continue
    }
    const mod = (await import(`${pathToFileURL(path).href}?t=${Date.now()}`)) as { default?: Command | Command[] }
    if (!mod.default) throw new Error(`${path}: expected a default export with a command or an array of commands`)
    for (const command of [mod.default].flat()) commands.push({ ...command, path })
  }
  return commands
}
