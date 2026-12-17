import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { traceReport } from "@/cli/trace"
import { type TraceEvent, traceFiles } from "@/index"
import { reply, start, waitFor } from "@/test/harness"

const dirs: string[] = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "defeat-trace-"))
  dirs.push(dir)
  return dir
}
const cwd = process.cwd()
const maxBytes = traceFiles.maxBytes
afterEach(() => {
  process.chdir(cwd)
  delete process.env.DEFEAT_TRACE
  delete process.env.DEFEAT_TRACE_FILE
  traceFiles.maxBytes = maxBytes
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const lines = (path: string): TraceEvent[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceEvent)

const commands = [
  { name: "rank", code: "$sum[1;$sum[2;3]]" },
  { name: "shop", code: "$toUpperCase[shop]" },
]

describe("DefeatClient trace option", () => {
  test("sink gets events only for the listed commands", async () => {
    const events: TraceEvent[] = []
    const { discord } = await start(commands, { trace: { commands: ["rank"], sink: (e) => events.push(e) } })
    expect((await reply(discord, "!shop"))?.content).toBe("SHOP")
    expect((await reply(discord, "!rank"))?.content).toBe("6")
    expect(events.map((e) => e.fn)).toEqual(["$sum", "$sum"])
    expect(events.every((e) => e.command === "rank")).toBe(true)
    expect(existsSync(join(cwd, ".defeat", "trace.jsonl"))).toBe(false)
  })

  test("commands also match the event type", async () => {
    const events: TraceEvent[] = []
    const { client } = await start([{ type: "clientReady", code: "$sum[1;1]" }, ...commands], {
      trace: { commands: ["clientReady"], sink: (e) => events.push(e) },
    })
    await waitFor(() => events.length > 0)
    expect(events[0]).toMatchObject({ command: "clientReady", fn: "$sum", result: "2" })
    client.emit("clientReady")
    await waitFor(() => events.length > 1)
    expect(events[1]?.run).not.toBe(events[0]?.run)
  })

  test("the bot token never reaches a trace", async () => {
    const events: TraceEvent[] = []
    const { discord } = await start([{ name: "t", code: "$toLowerCase[TEST-TOKEN is test-token]" }], {
      trace: { sink: (e) => events.push(e) },
    })
    await reply(discord, "!t")
    expect(events[0]?.args).toEqual(["TEST-TOKEN is ***"])
    expect(events[0]?.result).toBe("*** is ***")
  })

  test("trace: true writes JSON Lines to .defeat/trace.jsonl under the working directory", async () => {
    const dir = temp()
    process.chdir(dir)
    const { discord, client } = await start(commands, { trace: true })
    await reply(discord, "!rank")
    await reply(discord, "!shop")
    client.destroy()
    const events = lines(join(dir, ".defeat", "trace.jsonl"))
    expect(events.map((e) => e.command)).toEqual(["rank", "rank", "shop"])
    expect(events[0]?.file).toBeUndefined()
  })

  test("the file rotates past its size limit and keeps one old file", async () => {
    const dir = temp()
    const file = join(dir, "t.jsonl")
    traceFiles.maxBytes = 1500
    const { discord, client } = await start(commands, { trace: { file } })
    for (let i = 0; i < 12; i++) await reply(discord, "!rank")
    client.destroy()
    expect(existsSync(`${file}.1`)).toBe(true)
    expect(existsSync(`${file}.2`)).toBe(false)
    const size = (p: string) => readFileSync(p).length
    expect(size(file)).toBeLessThanOrEqual(1500)
    expect(size(`${file}.1`)).toBeLessThanOrEqual(1500)
    const all = [...lines(`${file}.1`), ...lines(file)]
    expect(all.every((e) => e.command === "rank")).toBe(true)
    expect(new Set(lines(file).map((e) => e.run)).size).toBeGreaterThan(0)
  })

  test("console prints each run as a tree", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {})
    try {
      const { discord } = await start([{ name: "c", code: "$if[$sum[1;1] == 2;yes]" }], { trace: { console: true } })
      await reply(discord, "!c")
      const printed = log.mock.calls.map((c) => String(c[0])).find((s) => s.startsWith("run "))
      expect(printed).toContain("· c ·")
      expect(printed).toContain('  $if[$sum[1;1] == 2;yes] → "yes"')
      expect(printed).toContain('    $sum[1;1] → "2"')
    } finally {
      log.mockRestore()
    }
  })

  test("console shows where a run failed", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {})
    try {
      const { discord, errors } = await start([{ name: "e", code: "a\n$if[true;$jsonParse[{bad]]" }], {
        trace: { console: true },
      })
      discord.message("!e")
      await waitFor(() => errors.length > 0)
      const printed = log.mock.calls.map((c) => String(c[0])).find((s) => s.startsWith("run "))
      expect(printed).toMatch(/\$jsonParse\[\{bad\] ✗ .* at 2:10/)
    } finally {
      log.mockRestore()
    }
  })

  test("DEFEAT_TRACE turns tracing on for the listed commands and DEFEAT_TRACE_FILE moves the file", async () => {
    const dir = temp()
    const file = join(dir, "env.jsonl")
    process.env.DEFEAT_TRACE = "shop, other"
    process.env.DEFEAT_TRACE_FILE = file
    const { discord, client } = await start(commands)
    await reply(discord, "!rank")
    await reply(discord, "!shop")
    client.destroy()
    expect(lines(file).map((e) => e.command)).toEqual(["shop"])
  })

  test("DEFEAT_TRACE=* traces everything into the default file", async () => {
    const dir = temp()
    process.chdir(dir)
    process.env.DEFEAT_TRACE = "*"
    const { discord, client } = await start(commands)
    await reply(discord, "!rank")
    await reply(discord, "!shop")
    client.destroy()
    expect(lines(join(dir, ".defeat", "trace.jsonl")).map((e) => e.command)).toEqual(["rank", "rank", "shop"])
  })

  test("an explicit trace option wins over the environment", async () => {
    const dir = temp()
    process.chdir(dir)
    process.env.DEFEAT_TRACE = "*"
    const { discord, client } = await start(commands, { trace: false })
    await reply(discord, "!rank")
    client.destroy()
    expect(existsSync(join(dir, ".defeat"))).toBe(false)
    process.env.DEFEAT_TRACE = "0"
    const second = await start(commands)
    await reply(second.discord, "!rank")
    second.client.destroy()
    expect(existsSync(join(dir, ".defeat"))).toBe(false)
  })

  test("works under sandbox and keeps runs apart", async () => {
    const events: TraceEvent[] = []
    const { discord, client } = await start(commands, { sandbox: true, trace: { sink: (e) => events.push(e) } })
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    await waitFor(() => client.cache.guilds.size === 1)
    await reply(discord, "!rank")
    await reply(discord, "!rank")
    expect(events.length).toBe(4)
    expect(new Set(events.map((e) => e.run)).size).toBe(2)
  })

  test("events of a command file carry its path, and defeat trace prints the tree", async () => {
    const dir = temp()
    writeFileSync(join(dir, "greet.ds"), "hi\n$toUpperCase[$jsonParse[{x]]")
    const file = join(dir, "trace.jsonl")
    const { discord, client, errors } = await start(dir, { trace: { file } })
    discord.message("!greet")
    await waitFor(() => errors.length > 0)
    client.destroy()
    const events = lines(file)
    expect(events[0]?.file).toBe(join(dir, "greet.ds"))
    const report = await traceReport("trace.jsonl", { cwd: dir, last: true, command: "greet" })
    expect(report).toMatch(/^run [0-9a-f]{8} · greet · greet\.ds · /)
    expect(report).toContain("  $toUpperCase[$jsonParse[{x]] ✗")
    expect(report).toMatch(/ {4}\$jsonParse\[\{x\] ✗ .* at greet\.ds 2:14/)
  })
})
