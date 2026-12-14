import { describe, expect, spyOn, test } from "bun:test"
import { compile, defineFunction, Registry, run, Scope, stdlib } from "@/core"
import { sqliteStore } from "@/store"
import { waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (code: string, options = {}) => run(compile(code, registry), options)

describe("review: syntax", () => {
  test("escaped operators in conditions stay text", () => {
    expect(exec("$if[\\(x == \\(x;T;F]")).toBe("T")
    expect(exec("$if[a\\&\\&b == a\\&\\&b;T;F]")).toBe("T")
    expect(exec("$if[a\\<b == a\\<c;T;F]")).toBe("F")
  })

  test("unsafe functions that ignore their arguments are still blocked", () => {
    const raw = defineFunction({ name: "$raw", tier: "unsafe", ignoreArgs: true, args: [], run: () => "" })
    expect(() => compile("$raw[x]", new Registry(raw))).toThrow(/unsafe/)
  })
})

describe("review: loops", () => {
  test("empty loop bodies still count steps", () => {
    expect(() => exec("$while[true;]", { maxSteps: 50 })).toThrow(/Step limit/)
    expect(() => exec("$loop[-1;]", { maxSteps: 50 })).toThrow(/Step limit/)
    expect(() => exec("$arrayCreate[a;20]$arrayForEach[a;x;]", { maxSteps: 10 })).toThrow(/Step limit/)
  })

  test("$while passes signals from its condition through", () => {
    expect(exec("$while[$stop;x]after")).toBeNull()
  })
})

describe("review: time", () => {
  test("$wait removes its abort listener when it finishes", async () => {
    let listeners = 0
    const signal = {
      aborted: false,
      addEventListener: () => listeners++,
      removeEventListener: () => listeners--,
    } as unknown as AbortSignal
    expect(await exec("$wait[1]$wait[1]done", { signal })).toBe("done")
    expect(listeners).toBe(0)
  })

  test("durations past the 32-bit timer limit are rejected", async () => {
    expect(() => exec("$setInterval[x;30d]")).toThrow(/24.8 days/)
    await expect(exec("$wait[25d]")).rejects.toThrow(/24.8 days/)
  })
})

describe("review: stdlib", () => {
  test("$bufferResize keeps the allocation cap", () => {
    expect(() => exec("$bufferAlloc[b;1]$bufferResize[b;20000000]")).toThrow(/16777216/)
  })

  test("$chalkLog ignores inherited style names", () => {
    const log = spyOn(console, "log").mockImplementation(() => {})
    exec("$chalkLog[x;constructor;__proto__]")
    expect(log).toHaveBeenCalledWith("x")
    log.mockRestore()
  })

  test("$httpRequest stops when the run is aborted", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
    const controller = new AbortController()
    const r = exec(`$httpRequest[http://localhost:${server.port};GET]done`, { signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    const settled = await Promise.race([
      Promise.resolve(r).then(
        () => "settled",
        () => "settled",
      ),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 1500)),
    ])
    server.stop(true)
    expect(settled).toBe("settled")
  })

  test("$wsOn callbacks get a fresh step budget and sync errors are caught", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no")),
      websocket: {
        open: (ws) => {
          for (let i = 1; i <= 10; i++) ws.send(String(i))
        },
        message: () => {},
      },
    })
    const rejections: unknown[] = []
    const onRejection = (e: unknown) => rejections.push(e)
    process.on("unhandledRejection", onRejection)
    const scope = new Scope()
    const code = `$let[id;$ws[ws://localhost:${server.port}]]$wsOn[$get[id];message;$let[last;$get[m]]$if[$get[m] == 3;$jsonParse[bad]];m]`
    await run(compile(code, registry), { scope, maxSteps: 20, net: { allowPrivate: true } })
    await waitFor(() => scope.get("last") === 10)
    await new Promise((r) => setTimeout(r, 20))
    process.off("unhandledRejection", onRejection)
    run(compile(`$wsClose[${scope.get("id")}]`, registry))
    server.stop(true)
    expect(rejections).toEqual([])
  })
})

describe("review: sqlite store", () => {
  test("list matches prefixes with astral characters", async () => {
    const s = await sqliteStore(":memory:")
    s.set("😀:a", 1)
    s.set("😀b", 2)
    expect(s.list("😀:")).toEqual([["😀:a", 1]])
    s.close()
  })

  test("bigint values can be stored", async () => {
    const s = await sqliteStore(":memory:")
    s.set("n", 12345678901234567890n)
    expect(s.get("n")).toBe("12345678901234567890")
    s.close()
  })
})
