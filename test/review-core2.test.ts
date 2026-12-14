import { describe, expect, test } from "bun:test"
import { createServer } from "node:net"
import { compile, Registry, run, Scope, stdlib } from "@/core"
import { pinnedHttp } from "@/core/net"
import { regexLimits } from "@/core/stdlib/regex"

const registry = new Registry(...stdlib)
const exec = (source: string, options = {}) => run(compile(source, registry), options)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("core review: crashes and freezes", () => {
  test("a reply with an impossible status rejects instead of crashing the process", async () => {
    const server = createServer((socket) => {
      socket.once("data", () => socket.end("HTTP/1.1 600 Weird\r\nContent-Length: 2\r\n\r\nhi"))
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    const port = (server.address() as { port: number }).port
    try {
      await expect(
        pinnedHttp(new URL(`http://x.invalid:${port}/`), { address: "127.0.0.1", family: 4 }, {}),
      ).rejects.toThrow("Invalid HTTP status 600")
    } finally {
      server.close()
    }
  })

  test("a script's framing headers are not sent next to the real body", async () => {
    let seen: Record<string, string | undefined> = {}
    using server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        seen = { te: req.headers.get("transfer-encoding") ?? undefined, body: await req.text() }
        return new Response("ok")
      },
    })
    const res = await pinnedHttp(
      new URL(`http://x.invalid:${server.port}/`),
      { address: "127.0.0.1", family: 4 },
      { method: "POST", body: "data", headers: { "transfer-encoding": "chunked", "content-length": "1" } },
    )
    expect(await res.text()).toBe("ok")
    expect(seen).toEqual({ te: undefined, body: "data" })
  })

  test("short text with an exploding pattern is stopped by the regex limit", () => {
    const before = regexLimits.timeout
    regexLimits.timeout = 100
    try {
      const started = performance.now()
      expect(() => exec("$replaceRegex[aaaaaaaaaaaaaaaaaaaaaaaaa;(a|a|a|a|a|a|a|a|a|a)*c;;x]")).toThrow("was stopped")
      expect(performance.now() - started).toBeLessThan(2000)
    } finally {
      regexLimits.timeout = before
    }
  })

  test("the timeout stops a synchronous run", () => {
    const started = performance.now()
    expect(() => exec("$loop[1000000;$let[x;$toUpperCase[abcdef]]]done", { timeout: 50, maxSteps: 1e9 })).toThrow(
      "time limit",
    )
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test("$async shares its caller's step budget", async () => {
    const errors: unknown[] = []
    await exec("$loop[50;$async[$loop[1000;x]]]", { maxSteps: 5000, onError: (e: unknown) => errors.push(e) })
    await sleep(20)
    expect(errors.length).toBeGreaterThan(0)
    expect(String(errors[0])).toContain("Step limit")
  })

  test("outputs past the size caps are refused", () => {
    expect(() => exec("$replace[$repeat[a;10000000];a;xx]")).toThrow("size limit")
    expect(() => exec("$let[r;$repeat[a;6000000]]$get[r]$get[r]")).toThrow("limit")
    expect(() => exec("$bar[1;1;10000000;xx]")).toThrow("limit")
  })

  test("bigints have a size cap", () => {
    expect(() => exec("$let[x;10]$loop[30;$let[x;$bigintMulti[$get[x];$get[x]]]]")).toThrow("too large")
    expect(exec("$bigintMulti[123456789012345678901;10]")).toBe("1234567890123456789010")
  })

  test("long operator chains are refused at compile time", () => {
    expect(() => compile(`$if[${Array(5000).fill("a").join("&&")};y;n]`, registry)).toThrow("operators")
  })

  test("many unknown functions with long names compile quickly", () => {
    const started = performance.now()
    expect(() => compile(`$${"x".repeat(100_000)} ${"$nope ".repeat(2000)}`, registry)).toThrow()
    expect(performance.now() - started).toBeLessThan(1500)
  })
})

describe("core review: wrong results", () => {
  test("local functions called from $async get their parameters", async () => {
    const scope = new Scope()
    await exec("$fn[greet;hi <$get[who]>;who]$async[$let[out;$call[greet;bob]]]", { scope })
    await sleep(10)
    expect(scope.get("out")).toBe("hi <bob>")
  })

  test("a parameter does not overwrite the defining scope's variable of the same name", () => {
    expect(exec("$let[n;5]$fn[f;$get[n];n]$call[f;1]-$get[n]")).toBe("1-5")
  })

  test("timers see the scope they were set in", async () => {
    const seen: string[] = []
    const registry2 = new Registry(...stdlib)
    await run(compile("$loop[3;$setTimeout[$log[<$get[i]>];5ms];i;true]", registry2), {
      data: {},
    })
    const original = console.log
    console.log = (...a: unknown[]) => seen.push(a.join(" "))
    try {
      await sleep(40)
    } finally {
      console.log = original
    }
    expect(seen.sort()).toEqual(["<1>", "<2>", "<3>"])
  })

  test("number literals equal the same text from a variable", () => {
    expect(exec("$let[x;1.50]$if[$get[x]==1.50;T;F]")).toBe("T")
    expect(exec("$let[x;007]$if[$get[x]==7;T;F]")).toBe("T")
    expect(exec("$if[abc==0;T;F]")).toBe("F")
  })

  test("text after a call that starts with a dot is kept", () => {
    expect(exec("$let[f;report]saved $get[f].txt")).toBe("saved report.txt")
    expect(exec("$let[d;example]https://$get[d].com/x")).toBe("https://example.com/x")
    expect(exec('$jsonLoad[o;{"a":{"b":2}}]$get[o].a.b')).toBe("2")
  })

  test("$jsonSet does not turn an array into an object", () => {
    expect(() => exec("$jsonLoad[a;[1,2,3]]$jsonSet[a;x;5]")).toThrow("not an index")
    expect(exec("$jsonLoad[a;[1,2,3]]$jsonSet[a;1;5]$jsonStringify[a]")).toEndWith("[1,5,3]")
  })

  test("big integers in JSON keep every digit", () => {
    expect(exec("$jsonLoad[x;123456789012345678901]$get[x]")).toBe("123456789012345678901")
    expect(exec('$jsonLoad[o;{"id":123456789012345678,"s":"9999999999999999999"}]$jsonGet[$get[o];id]')).toBe(
      "123456789012345678",
    )
  })

  test("smaller results", () => {
    expect(exec("$bar[5;0;4]")).toBe("████")
    expect(exec("$intToHex[-1]")).toBe("-000001")
    expect(exec("$parseDigital[-1000]")).toBe("-00:00:01")
    expect(exec("$isValidHex[12zz]")).toBe("false")
    expect(exec("$isValidHex[#ff00aa]")).toBe("true")
  })

  test("a registry with a duplicate name is left as it was", () => {
    const r = new Registry()
    const fn = (name: string) => ({ name, run: () => "" })
    expect(() => r.add({ name: "m", functions: [fn("$a"), fn("$a")] } as never)).toThrow("already defined")
    expect(r.get("$a")).toBeUndefined()
  })
})
