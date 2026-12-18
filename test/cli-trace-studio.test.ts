import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { projectRoot, STUDIO_MISSING, studio } from "@/cli/studio"
import { parseTrace, traceReport } from "@/cli/trace"
import type { TraceEvent } from "@/core"

const dirs: string[] = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "defeat-cli-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const cli = join(import.meta.dir, "..", "src", "cli.ts")
const defeat = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, ["--no-install", cli, ...args], { cwd, encoding: "utf8" })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

const event = (e: Partial<TraceEvent>): TraceEvent => ({
  run: "r1",
  command: "rank",
  id: 1,
  parent: 0,
  fn: "$sum",
  span: { start: 0, end: 9 },
  depth: 0,
  args: [],
  ms: 1,
  ...e,
})

const sample = [
  event({ id: 2, parent: 1, depth: 1, fn: "$sum", args: ["2", "3"], result: "5", span: { start: 7, end: 16 } }),
  event({ id: 1, fn: "$sum", args: ["1", "5"], result: "6", span: { start: 0, end: 17 }, ms: 2 }),
  event({ run: "r2", command: "shop", id: 1, fn: "$stop", signal: "stop" }),
  event({ run: "r3", command: "rank", id: 1, fn: "$if", args: ["true", "$x"], error: "boom", file: "cmd.ds" }),
  event({ run: "r3", command: "rank", id: 2, parent: 1, fn: "truncated", depth: 1 }),
]
const jsonl = `${sample.map((e) => JSON.stringify(e)).join("\n")}\nnot json\n{"run":1}\n\n`

describe("defeat trace", () => {
  test("parseTrace skips lines that are not events", () => {
    expect(parseTrace(jsonl).length).toBe(5)
  })

  test("prints every run as a tree", async () => {
    const dir = temp()
    writeFileSync(join(dir, "t.jsonl"), jsonl)
    writeFileSync(join(dir, "cmd.ds"), "abc\n$if[true;$x]")
    const report = (await traceReport("t.jsonl", { cwd: dir })) as string
    const runs = report.split("\n\n")
    expect(runs.length).toBe(3)
    expect(runs[0]).toBe(
      ["run r1 · rank · 2.00 ms", '  $sum[1;5] → "6" (2.00 ms)', '    $sum[2;3] → "5" (1.00 ms)'].join("\n"),
    )
    expect(runs[1]).toBe(["run r2 · shop · 1.00 ms", "  $stop ⇢ stop (1.00 ms)"].join("\n"))
    expect(runs[2]).toBe(
      [
        "run r3 · rank · cmd.ds · 1.00 ms",
        "  $if[true;$x] ✗ boom at cmd.ds 1:1 (1.00 ms)",
        "    … trace stopped after 5000 calls",
      ].join("\n"),
    )
  })

  test("--last and --command pick runs", async () => {
    const dir = temp()
    writeFileSync(join(dir, "t.jsonl"), jsonl)
    expect(await traceReport("t.jsonl", { cwd: dir, last: true })).toStartWith("run r3")
    const shop = (await traceReport("t.jsonl", { cwd: dir, command: "shop" })) as string
    expect(shop).toStartWith("run r2")
    expect(shop).not.toContain("run r1")
    expect(await traceReport("t.jsonl", { cwd: dir, command: "rank", last: true })).toStartWith("run r3")
    expect(await traceReport("t.jsonl", { cwd: dir, command: "nope" })).toBe("")
    expect(await traceReport("missing.jsonl", { cwd: dir })).toBeUndefined()
  })

  test("command line", () => {
    const dir = temp()
    mkdirSync(join(dir, ".defeat"))
    writeFileSync(join(dir, ".defeat", "trace.jsonl"), jsonl)
    const all = defeat(dir, "trace")
    expect(all.code).toBe(0)
    expect(all.out).toContain("run r1")
    const last = defeat(dir, "trace", "--last", "--command", "rank")
    expect(last.out).toStartWith("run r3")
    expect(last.out).not.toContain("run r1")
    expect(defeat(dir, "trace", "--command", "nope").out).toContain("No traced runs of nope")
    const missing = defeat(dir, "trace", "none.jsonl")
    expect(missing.code).toBe(1)
    expect(missing.err).toContain("no trace file at none.jsonl")
  })

  test("help", () => {
    const dir = temp()
    for (const args of [[], ["--help"], ["-h"], ["help"]]) {
      const r = defeat(dir, ...args)
      expect(r.code).toBe(0)
      expect(r.out).toContain("defeat studio [--port <n>] [--no-open]")
      expect(r.out).toContain("defeat trace [file] [--last] [--command <name>]")
    }
    expect(defeat(dir, "bogus").code).toBe(1)
  })
})

const fakeStudio = (root: string) => {
  const pkg = join(root, "node_modules", "@bydefeat", "defeat.studio")
  mkdirSync(pkg, { recursive: true })
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@bydefeat/defeat.studio", type: "module", exports: { ".": "./index.js" } }),
  )
  writeFileSync(
    join(pkg, "index.js"),
    `import { writeFileSync } from "node:fs"
export async function startStudio(options) {
  globalThis.studioCalls = [...(globalThis.studioCalls ?? []), options]
  writeFileSync(${JSON.stringify(join(root, "called.json"))}, JSON.stringify(options))
}
`,
  )
}

describe("defeat studio", () => {
  test("finds the project root by its DefeatScript dependency", () => {
    const root = temp()
    writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { "@bydefeat/defeatscript": "^1" } }))
    const deep = join(root, "src", "commands")
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(root, "src", "package.json"), JSON.stringify({ name: "inner" }))
    expect(projectRoot(deep)).toBe(root)
    const lone = temp()
    expect(projectRoot(lone)).toBe(lone)
  })

  test("resolves the studio from the project root and calls startStudio", async () => {
    const root = temp()
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "@bydefeat/defeatscript": "^1" } }))
    fakeStudio(root)
    const sub = join(root, "commands")
    mkdirSync(sub)
    const g = globalThis as { studioCalls?: unknown[] }
    g.studioCalls = []
    expect(await studio({ cwd: sub })).toBe(true)
    expect(await studio({ cwd: sub, port: 5000, open: false })).toBe(true)
    expect(g.studioCalls).toEqual([
      { root, port: 4747, open: true },
      { root, port: 5000, open: false },
    ])
  })

  test("says how to install it when it is missing", async () => {
    const root = temp()
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await studio({ cwd: root })).toBe(false)
      expect(error).toHaveBeenCalledWith("DefeatStudio is not installed. Run: npm i -D @bydefeat/defeat.studio")
    } finally {
      error.mockRestore()
    }
    expect(STUDIO_MISSING).toBe("DefeatStudio is not installed. Run: npm i -D @bydefeat/defeat.studio")
  })

  test("command line", async () => {
    const missing = temp()
    const r = defeat(missing, "studio")
    expect(r.code).toBe(1)
    expect(r.err.trim()).toBe(STUDIO_MISSING)
    const root = temp()
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "@bydefeat/defeatscript": "^1" } }))
    fakeStudio(root)
    const ok = defeat(root, "studio", "--port", "4800", "--no-open")
    expect(ok.code).toBe(0)
    expect(JSON.parse(await Bun.file(join(root, "called.json")).text())).toEqual({ root, port: 4800, open: false })
    expect(defeat(root, "studio", "--port", "x").code).toBe(1)
  })
})
