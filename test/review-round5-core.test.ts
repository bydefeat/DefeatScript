import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkFiles } from "@/cli/check"
import { compile, Registry, regexLimits, run, Scope, stdlib } from "@/core"
import { waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (source: string, options: Parameters<typeof run>[1] = {}) => run(compile(source, registry), options)
const error = async (p: unknown) => {
  try {
    await p
  } catch (e) {
    return String(e)
  }
  return "no error"
}

describe("round 5 core: errors", () => {
  test("$try does not catch the step limit or the time limit", async () => {
    expect(() => exec("$try[$while[true;x];caught]after", { maxSteps: 100 })).toThrow("Step limit")
    expect(await error(exec("$try[$wait[1s];caught]after", { timeout: 30 }))).toContain("Run aborted")
  })

  test("stdlib errors name the function and where it was called", () => {
    expect(() => exec("ok\n  $jsonParse[nope]")).toThrow("$jsonParse: Invalid JSON (at 2:3)")
    expect(exec("$try[$jsonParse[nope];$error]")).toBe("$jsonParse: Invalid JSON (at 1:6)")
  })

  test("$httpRequest reports network errors instead of returning nothing", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("x") })
    const port = server.port
    server.stop(true)
    const out = await error(exec(`$httpRequest[http://127.0.0.1:${port}/;GET]`, { net: { allowPrivate: true } }))
    expect(out).toContain("$httpRequest: ")
  })
})

describe("round 5 core: conditions", () => {
  test("hex and binary literals in conditions are text, as they are in variables", () => {
    expect(exec("$if[0x10 == 16;T;F] $if[0b10000 == 16;T;F]")).toBe("F F")
    expect(exec("$if[16.0 == 16;T;F] $if[1e3 == 1000;T;F] $if[-2 < 1;T;F]")).toBe("T T T")
  })
})

describe("round 5 core: cli", () => {
  test("defeat check loads extensions through definitions()", async () => {
    const dir = await mkdtemp(join(tmpdir(), "defeat-ext-"))
    const ext = join(dir, "ext.mjs")
    const cmd = join(dir, "hello.ds")
    await writeFile(
      ext,
      'export const definitions = () => ({ name: "x", functions: [{ name: "$hello", run: () => "hi" }] })\n',
    )
    await writeFile(cmd, "$hello")
    expect((await checkFiles([cmd])).errors.map((e) => e.message)).toEqual(["Unknown function $hello"])
    expect((await checkFiles([cmd], {}, [ext])).errors).toEqual([])
  })
})

describe("round 5 core: stdlib", () => {
  const before = { ...regexLimits }
  afterEach(() => Object.assign(regexLimits, before))

  test("$replaceRegex blocks the bot for at most its per-run budget in total", () => {
    regexLimits.timeout = 100
    regexLimits.perRun = 250
    const started = performance.now()
    const out = exec("$loop[6;$try[$replaceRegex[aaaaaaaaaaaaaaaaaaaaaaaaa;(a|a|a|a|a|a|a|a|a|a)*c;;x];$error]]")
    expect(performance.now() - started).toBeLessThan(500)
    expect(String(out)).toContain("already spent")
  })

  test("$encrypt uses a random salt and still decrypts text from older versions", async () => {
    const [a, b] = String(await exec("$encrypt[secret;k] $encrypt[secret;k]")).split(" ") as [string, string]
    expect(a).toStartWith("v2:")
    expect(a.slice(0, 35)).not.toBe(b.slice(0, 35))
    expect(await exec(`$decrypt[${a};k]`)).toBe("secret")
    const te = new TextEncoder()
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: te.encode("defeat"), iterations: 100_000, hash: "SHA-256" },
      await crypto.subtle.importKey("raw", te.encode("k"), "PBKDF2", false, ["deriveKey"]),
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    )
    const iv = new Uint8Array(12)
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode("old")))
    const hex = Buffer.concat([iv, data]).toString("hex")
    expect(await exec(`$decrypt[${hex};k]`)).toBe("old")
  })

  test("$advancedBar with a max of 0, $round with many decimals, $jsonSet on a new variable", () => {
    expect(exec("$advancedBar[0;0;3;a;b] $advancedBar[5;0;3;a;b]")).toBe("aaa bbb")
    expect(exec("$round[1.5;400] $round[5;-400] $round[1.234;2]")).toBe("1.5 0 1.23")
    expect(exec("$jsonSet[o;a;1]$get[o] $jsonSet[p;a;b;1]$has[p]")).toBe('true{"a":1} falsefalse')
  })

  test("system information is refused under sandbox", () => {
    for (const fn of ["$os", "$ram", "$ramTotal", "$nodeVersion", "$cpuModel"]) {
      expect(() => compile(fn, registry, { sandbox: true })).toThrow("disabled in sandbox mode")
      expect(compile(fn, registry)).toBeDefined()
    }
  })

  test("$async and timers keep the timezone and pending http settings", async () => {
    const local = new Date(0).toLocaleTimeString("en-US")
    const zone = ["Etc/GMT+12", "Etc/GMT-14"].find(
      (z) => new Date(0).toLocaleTimeString("en-US", { timeZone: z }) !== local,
    ) as string
    const expected = new Date(0).toLocaleTimeString("en-US", { timeZone: zone })
    const seen: (string | null)[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        seen.push(req.headers.get("x-key"))
        return new Response("ok")
      },
    })
    const scope = new Scope()
    try {
      await exec(
        `$setTimezone[${zone}]$httpAddHeader[x-key;v]$async[$let[a;$parseDate[0;LocaleTime]]$httpRequest[${server.url};GET]]$setTimeout[$let[t;$parseDate[0;LocaleTime]];1]`,
        { scope, net: { allowPrivate: true } },
      )
      await waitFor(() => scope.has("a") && scope.has("t") && seen.length === 1)
      expect([scope.get("a"), scope.get("t"), seen[0]]).toEqual([expected, expected, "v"])
    } finally {
      server.stop(true)
    }
  })
})
