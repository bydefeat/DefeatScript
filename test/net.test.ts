import { describe, expect, test } from "bun:test"
import { compile, defaultNet, guardedFetch, isPrivateAddress, Registry, Resources, run, Scope, stdlib } from "@/core"
import { start, waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (code: string, options: Parameters<typeof run>[1] = {}) => run(compile(code, registry), options)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const error = async (p: unknown) => {
  try {
    await p
  } catch (e) {
    return String(e)
  }
  return "no error"
}

describe("network policy", () => {
  test("private, loopback, link-local and mapped addresses are recognised", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::",
    ])
      expect(isPrivateAddress(ip)).toBe(true)
    for (const ip of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])
      expect(isPrivateAddress(ip)).toBe(false)
  })

  test("$httpRequest refuses private hosts unless allowed, with an error the script sees", async () => {
    using server = Bun.serve({ port: 0, fetch: () => Response.json({ ok: true }) })
    expect(await error(exec(`$httpRequest[${server.url};GET]`))).toContain("private or local address")
    expect(await error(exec("$httpRequest[http://169.254.169.254/latest/meta-data;GET]"))).toContain("private")
    expect(await error(exec("$httpRequest[http://[::1]:1/;GET]"))).toContain("private")
    expect(await error(exec("$httpRequest[file:///etc/passwd;GET]"))).toContain("Only http, https")
    expect(await exec(`$httpRequest[${server.url};GET]$httpResult[ok]`, { net: { allowPrivate: true } })).toBe(
      "200true",
    )
  })

  test("every redirect hop is checked, not only the first URL", async () => {
    const real = globalThis.fetch
    const asked: string[] = []
    // a public address (no DNS needed) that redirects to the cloud metadata address
    globalThis.fetch = (async (url: URL | string) => {
      asked.push(String(url))
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } })
    }) as typeof fetch
    try {
      expect(await error(guardedFetch("http://1.1.1.1/", {}, defaultNet))).toContain("private")
      expect(asked).toEqual(["http://1.1.1.1/"])
    } finally {
      globalThis.fetch = real
    }
  })

  test("response bodies over the limit are refused", async () => {
    using server = Bun.serve({ port: 0, fetch: () => new Response("x".repeat(5000)) })
    expect(
      await error(exec(`$httpRequest[${server.url};GET]`, { net: { allowPrivate: true, maxBytes: 1000 } })),
    ).toContain("over the limit")
  })

  test("sockets get ids nobody can guess and belong to their owner", async () => {
    using server = Bun.serve({
      port: 0,
      fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no")),
      websocket: { message: () => {} },
    })
    const resources = new Resources()
    const scope = new Scope()
    await exec(`$let[id;$ws[ws://localhost:${server.port}]]`, {
      scope,
      resources,
      net: { allowPrivate: true },
    })
    const id = String(scope.get("id"))
    expect(id).toMatch(/^ws_[0-9a-f]{16}$/)
    expect(resources.sockets.has(id)).toBe(true)
    // another owner cannot reach it
    expect(await exec(`$wsState[${id}]`, { resources: new Resources() })).toBe("")
    resources.clearAll()
    expect(resources.sockets.size).toBe(0)
    expect(await error(exec(`$ws[ws://localhost:${server.port}]`))).toContain("private")
  })
})

describe("lifetimes", () => {
  test("an interval outlives the deadline of the run that started it, each tick gets its own", async () => {
    const scope = new Scope()
    const resources = new Resources()
    await exec("$let[n;0]$setInterval[$letSum[n;1];20ms]", { scope, resources, timeout: 30 })
    await sleep(150)
    expect(Number(scope.get("n"))).toBeGreaterThan(3)
    resources.clearAll()
  })

  test("each tick is still limited by the timeout", async () => {
    const errors: unknown[] = []
    const resources = new Resources()
    await exec("$setTimeout[$wait[200ms]$log[never];1ms]", {
      resources,
      timeout: 30,
      onError: (e) => errors.push(e),
    })
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("aborted")
  })

  test("cancelling the owner ends waits and timers", async () => {
    const cancel = new AbortController()
    const scope = new Scope()
    const resources = new Resources()
    const running = exec("$let[n;0]$setInterval[$letSum[n;1];10ms]$wait[10s]", {
      scope,
      resources,
      signal: cancel.signal,
    })
    await sleep(40)
    cancel.abort()
    expect(await error(running)).toContain("aborted")
    const seen = scope.get("n")
    await sleep(40)
    expect(scope.get("n")).toBe(seen as number)
  })

  test("destroy() ends the client's running scripts", async () => {
    const { discord, client, errors } = await start([{ name: "w", code: "$wait[10s]done" }])
    discord.message("!w")
    await sleep(30)
    client.destroy()
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("aborted")
    expect(discord.posts).toHaveLength(0)
  })
})
