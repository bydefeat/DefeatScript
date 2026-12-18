import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, readFileSync, watch } from "node:fs"
import { basename, join, relative, resolve, sep } from "node:path"
import process from "node:process"
import { isCommandFile } from "@/discord/commands/loader"
import { ignored } from "@/discord/commands/watch"

export function findEntry(cwd: string): string | undefined {
  try {
    const { main } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { main?: unknown }
    if (typeof main === "string") return main
  } catch {}
  return ["index.ts", "index.js", "src/index.ts", "src/index.js"].find((f) => existsSync(join(cwd, f)))
}

const isSource = (path: string) => /\.[mc]?[jt]s$|\.json$/.test(path) || basename(path).startsWith(".env")

const runtimeArgs = (entry: string) => {
  if ("Deno" in globalThis) return ["run", "-A", entry]
  const strip =
    !("Bun" in globalThis) && /\.[mc]?ts$/.test(entry) && !(process.features as { typescript?: unknown }).typescript
  return strip ? ["--experimental-strip-types", entry] : [entry]
}

export function dev(options: { cwd: string; entry?: string }): boolean {
  const { cwd } = options
  const entry = options.entry ?? findEntry(cwd)
  if (!entry || !existsSync(resolve(cwd, entry))) {
    console.error(
      `defeat: ${entry ? `no file ${entry}` : "no entry file"}; pass one (defeat dev bot.ts) or set main in package.json`,
    )
    return false
  }
  const commandDirs = new Set<string>()
  let child: ChildProcess | undefined
  const start = () => {
    commandDirs.clear()
    const proc = spawn(process.execPath, runtimeArgs(entry), {
      cwd,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      env: { ...process.env, DEFEAT_WATCH: "1" },
    })
    child = proc
    proc.on("message", (m) => {
      const dir = (m as { defeatWatch?: unknown } | null)?.defeatWatch
      if (typeof dir === "string") commandDirs.add(dir)
    })
    proc.on("exit", (code, signal) => {
      if (child === proc) console.log(`defeat: ${entry} exited (${signal ?? code}), waiting for changes`)
    })
  }
  let stopping = false
  const restart = (path: string) => {
    console.log(`defeat: ${relative(cwd, path)} changed, restarting`)
    if (stopping) return
    const old = child
    child = undefined
    if (!old || old.exitCode !== null || old.signalCode !== null) return start()
    stopping = true
    old.once("exit", () => {
      stopping = false
      start()
    })
    old.kill()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(cwd, { recursive: true }, (_event, file) => {
    if (!file || ignored(file) || !isSource(file)) return
    const path = resolve(cwd, file)
    if ([...commandDirs].some((d) => path === d || (isCommandFile(path) && path.startsWith(d + sep)))) return
    clearTimeout(timer)
    timer = setTimeout(() => restart(path), 200)
  })
  const stop = () => {
    watcher.close()
    clearTimeout(timer)
    const proc = child
    child = undefined
    proc?.kill()
    process.exit(130)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  console.log(`defeat: running ${entry}, reloading command files in place and restarting on other changes`)
  start()
  return true
}
