import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { findEntry } from "@/cli/dev"
import { ignored } from "@/discord/commands/watch"
import { reply, start, waitFor } from "@/test/harness"

const dirs: string[] = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "defeat-dev-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const settle = () => new Promise((r) => setTimeout(r, 150))

describe("watch", () => {
  test("reloads changed command files in place and keeps the old command when a file breaks", async () => {
    const dir = temp()
    writeFileSync(join(dir, "hi.ds"), "one")
    const log = spyOn(console, "log").mockImplementation(() => {})
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      const { discord, client } = await start(dir, { watch: true })
      await settle()
      expect(await reply(discord, "!hi")).toMatchObject({ content: "one" })
      writeFileSync(join(dir, "hi.ds"), "two")
      await waitFor(() => log.mock.calls.some((c) => String(c[0]).includes("reloaded")))
      expect(await reply(discord, "!hi")).toMatchObject({ content: "two" })
      writeFileSync(join(dir, "hi.ds"), "ok\n$if[")
      await waitFor(() => error.mock.calls.length > 0)
      expect(String(error.mock.calls[0]?.[0])).toMatch(/hi\.ds:2:1 .*kept the previous version/)
      expect(await reply(discord, "!hi")).toMatchObject({ content: "two" })
      writeFileSync(join(dir, "bye.ds"), "later")
      await waitFor(() => client.commands.some((c) => c.names.includes("bye")))
      unlinkSync(join(dir, "bye.ds"))
      await waitFor(() => !client.commands.some((c) => c.names.includes("bye")))
      expect(client.commands.filter((c) => c.names.includes("hi")).length).toBe(1)
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })

  test("picks up command folders that are renamed or removed", async () => {
    const dir = temp()
    mkdirSync(join(dir, "admin"))
    writeFileSync(join(dir, "admin", "kick.ds"), "kicked")
    const log = spyOn(console, "log").mockImplementation(() => {})
    try {
      const { discord, client } = await start(dir, { watch: true })
      await settle()
      const paths = () => client.commands.map((c) => c.command.path)
      expect(paths()).toEqual([join(dir, "admin", "kick.ds")])
      renameSync(join(dir, "admin"), join(dir, "mod"))
      await waitFor(() => paths().join() === join(dir, "mod", "kick.ds"))
      expect(await reply(discord, "!kick")).toMatchObject({ content: "kicked" })
      rmSync(join(dir, "mod"), { recursive: true })
      await waitFor(() => paths().length === 0)
    } finally {
      log.mockRestore()
    }
  })

  test("ignores node_modules, dist and hidden folders", () => {
    expect(ignored(join("node_modules", "x", "a.ds"))).toBe(true)
    expect(ignored(join("dist", "a.js"))).toBe(true)
    expect(ignored(join(".git", "HEAD"))).toBe(true)
    expect(ignored(join("commands", "a.ds"))).toBe(false)
    expect(ignored(".env")).toBe(false)
  })
})

describe("defeat dev", () => {
  test("finds the entry from package.json main or an index file", () => {
    const dir = temp()
    expect(findEntry(dir)).toBeUndefined()
    writeFileSync(join(dir, "index.js"), "")
    expect(findEntry(dir)).toBe("index.js")
    writeFileSync(join(dir, "package.json"), JSON.stringify({ main: "bot.ts" }))
    expect(findEntry(dir)).toBe("bot.ts")
  })

  test("restarts the bot on changes outside its command folders", async () => {
    const dir = temp()
    mkdirSync(join(dir, "commands"))
    writeFileSync(
      join(dir, "bot.mjs"),
      `process.send?.({ defeatWatch: ${JSON.stringify(join(dir, "commands"))} })
console.log("started", process.pid)
setTimeout(() => process.exit(), 8000)
`,
    )
    const cli = spawn(process.execPath, [join(import.meta.dir, "..", "src", "cli.ts"), "dev", "bot.mjs"], { cwd: dir })
    let out = ""
    cli.stdout.on("data", (d) => {
      out += d
    })
    const starts = () => out.split("started").length - 1
    try {
      await waitFor(() => starts() === 1, 5000)
      await settle()
      writeFileSync(join(dir, "commands", "a.ds"), "x")
      writeFileSync(join(dir, "data.sqlite"), "x")
      await new Promise((r) => setTimeout(r, 500))
      expect(out).not.toContain("changed, restarting")
      writeFileSync(join(dir, "config.json"), "{}")
      await waitFor(() => starts() === 2, 5000)
      expect(out).toContain("config.json changed, restarting")
      writeFileSync(join(dir, ".env"), "A=1")
      await waitFor(() => starts() === 3, 5000)
    } finally {
      cli.kill()
      for (const [, pid] of out.matchAll(/started (\d+)/g))
        try {
          process.kill(Number(pid))
        } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
  }, 15000)

  test("changes during a slow shutdown restart the bot once", async () => {
    const dir = temp()
    writeFileSync(join(dir, "bot.mjs"), `console.log("started", process.pid)\nsetTimeout(() => process.exit(), 8000)\n`)
    writeFileSync(
      join(dir, "slow.mjs"),
      `import { ChildProcess } from "node:child_process"
const kill = ChildProcess.prototype.kill
ChildProcess.prototype.kill = function (...args) {
  setTimeout(() => kill.apply(this, args), 600)
  return true
}
`,
    )
    const cli = spawn(
      process.execPath,
      ["--preload", "./slow.mjs", join(import.meta.dir, "..", "src", "cli.ts"), "dev", "bot.mjs"],
      {
        cwd: dir,
      },
    )
    let out = ""
    cli.stdout.on("data", (d) => {
      out += d
    })
    const pids = () => [...out.matchAll(/started (\d+)/g)].map((m) => Number(m[1]))
    const alive = () =>
      pids().filter((pid) => {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        }
      })
    try {
      await waitFor(() => pids().length === 1, 5000)
      await settle()
      writeFileSync(join(dir, "a.json"), "1")
      await new Promise((r) => setTimeout(r, 350))
      writeFileSync(join(dir, "b.json"), "2")
      await waitFor(() => pids().length >= 2, 5000)
      await new Promise((r) => setTimeout(r, 1500))
      expect(pids().length).toBe(2)
      expect(alive().length).toBe(1)
    } finally {
      cli.kill()
      for (const pid of pids())
        try {
          process.kill(pid)
        } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
  }, 15000)
})
