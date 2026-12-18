import { existsSync, type FSWatcher, watch } from "node:fs"
import { readFile } from "node:fs/promises"
import { relative, resolve } from "node:path"
import process from "node:process"
import { compile, DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { isCommandFile, loadCommandFile, where } from "@/discord/commands/loader"
import type { Command } from "@/discord/commands/prefix"

export const ignored = (file: string) => /(^|[\\/])(node_modules|dist|\.[^\\/]*)[\\/]/.test(file)

const rel = (path: string) => relative(process.cwd(), path) || path

const position = async (client: DefeatClient, path: string, commands: Command[], error: unknown) => {
  const text = await readFile(path, "utf8").catch(() => "")
  for (const c of commands)
    try {
      compile(c.code, client.registry)
    } catch (e) {
      if (e instanceof DefeatError) return { ...where(text, c.code, e.span?.start ?? 0), message: e.reason }
    }
  const message = error instanceof Error ? error.message : String(error)
  return { line: 1, col: 1, message: message.startsWith(`${path}: `) ? message.slice(path.length + 2) : message }
}

export async function reloadFile(client: DefeatClient, path: string): Promise<void> {
  if (!existsSync(path)) {
    client.replaceFileCommands([], path)
    console.log(`defeat: removed ${rel(path)}`)
    return
  }
  let commands: Command[] = []
  try {
    commands = await loadCommandFile(path)
    client.replaceFileCommands(commands, path)
    console.log(`defeat: reloaded ${rel(path)} (${commands.length} command${commands.length === 1 ? "" : "s"})`)
  } catch (e) {
    const { line, col, message } = await position(client, path, commands, e)
    console.error(`${rel(path)}:${line}:${col} ${message} (kept the previous version)`)
  }
}

export function watchCommands(client: DefeatClient, dir: string): FSWatcher {
  const changed = new Set<string>()
  let queue = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = async () => {
    const paths = [...changed]
    changed.clear()
    for (const path of paths) await reloadFile(client, path)
  }
  const watcher = watch(dir, { recursive: true }, (_event, file) => {
    if (!file || ignored(file) || !isCommandFile(file)) return
    changed.add(resolve(dir, file))
    clearTimeout(timer)
    timer = setTimeout(() => {
      queue = queue.then(flush)
    }, 100)
  })
  watcher.on("close", () => clearTimeout(timer))
  process.send?.({ defeatWatch: resolve(dir) })
  return watcher
}
