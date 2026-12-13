import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkFiles, registry } from "@/cli/check"
import { docs } from "@/cli/docs"
import { migrate, migrateFiles } from "@/cli/migrate"
import { check, parse } from "@/core"

const reg = registry()
const code = (src: string) => migrate(src, reg).code
const valid = (src: string) => check(parse(src), reg, src).map((e) => e.message)

describe("migrate", () => {
  test("leaves already valid code alone", () => {
    for (const src of ["Pong! $ping ms", "$if[$argCount == 0;a;b]", "$title[x]$description[\\;y]"])
      expect(code(src)).toBe(src)
  })

  test("fixes case, reports unknown names without touching them", () => {
    expect(code("$PING")).toBe("$ping")
    const m = migrate("$pingms costs $USD", reg)
    expect(m.code).toBe("$pingms costs $USD")
    expect(m.problems.map((p) => p.offset)).toEqual([0, 14])
    expect(m.problems[0]?.message).toContain("$ping\\ms")
  })

  test("escapes what DefeatScript would read differently", () => {
    expect(code("$username.com")).toBe("$username\\.com")
    expect(code("$ping[x]")).toBe("$ping\\[x]")
    expect(code("$title[a[b]")).toBe("$title[a\\[b]")
  })

  test("backslashes after the last function stay literal", () => {
    expect(code("a\\;b $ping c\\d")).toBe("a\\;b $ping c\\\\d")
    expect(code("no functions \\o/")).toBe("no functions \\\\o/")
  })

  test("conditions", () => {
    expect(code("$if[$and[$argCount==1;$argCount<3];a;b]")).toBe("$if[$argCount==1 && $argCount<3;a;b]")
    expect(code("$if[$or[$and[$argCount==1;$ping>2];$ping==0];a]")).toBe("$if[($argCount==1 && $ping>2) || $ping==0;a]")
    expect(code("$if[$message;a]")).toBe("$if[$message == true;a]")
    expect(code("$if[$message==hello (world);a]")).toBe('$if[$message=="hello (world)";a]')
    expect(code("$if[$message==null;a]")).toBe('$if[$message=="null";a]')
    const m = migrate("$if[$message==a&&$ping;x]", reg)
    expect(m.problems.length).toBe(1)
  })

  test("output compiles", () => {
    for (const src of ["$PING costs \\$USD $username.com", "$if[$and[$argCount==1;$message];a;b]"])
      expect(valid(code(src))).toEqual([])
  })

  test("legacy compile errors leave the code unchanged", () => {
    const m = migrate("$title[x", reg)
    expect(m.code).toBe("$title[x")
    expect(m.problems[0]?.message).toContain("missing ]")
  })
})

describe("files", () => {
  test("check reports path:line:col and migrate --write rewrites", async () => {
    const dir = await mkdtemp(join(tmpdir(), "defeat-cli-"))
    await writeFile(join(dir, "bad.ds"), "Hi\n  $sun[1;2]")
    await writeFile(join(dir, "mod.ts"), 'export default [{ name: "a", code: "$PING ok" }]\n')
    const r = await checkFiles([dir])
    expect(r.commands).toBe(2)
    expect(r.errors.map((e) => [e.line, e.col, e.message])).toEqual([
      [2, 3, "Unknown function $sun, did you mean $sum?"],
      [1, 37, "Unknown function $PING, did you mean $ping?"],
    ])
    await migrateFiles([dir], true)
    expect(await readFile(join(dir, "mod.ts"), "utf8")).toBe('export default [{ name: "a", code: "$ping ok" }]\n')
  })
})

test("docs", () => {
  const d = docs()
  const ifFn = d.functions.find((f) => f.name === "$if")
  expect(ifFn?.module).toBe("control")
  expect(ifFn?.args[0]?.kind).toBe("lazyExpr")
  expect(d.events.some((e) => e.name === "messageCreate")).toBe(true)
  expect(d.enums.SortType).toEqual(["asc", "desc"])
})
