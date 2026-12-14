import { describe, expect, test } from "bun:test"
import { DefeatError } from "@/core"
import { Quotas } from "@/discord/quota"
import { majorOf, type RateLimitInfo, Rest, routeKey } from "@/discord/rest"
import { memoryStore } from "@/store"
import { start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A Discord stand-in that answers each request with the headers `answer` picks, logging the order. */
const server = (
  answer: (path: string, n: number) => { status?: number; headers?: Record<string, string>; body?: unknown },
) => {
  const log: string[] = []
  let n = 0
  const s = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname
      log.push(`${req.method} ${path}`)
      const a = answer(path, ++n)
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), {
        status: a.status ?? 200,
        headers: { "content-type": "application/json", ...a.headers },
      })
    },
  })
  return { log, rest: new Rest("t", `http://localhost:${s.port}`), stop: () => s.stop(true) }
}

describe("rate limit buckets", () => {
  test("route keys share one key for every emoji, and majors are the channel, guild or webhook", () => {
    expect(routeKey("PUT", "/channels/123456789012345678/messages/223456789012345678/reactions/%F0%9F%91%8D/@me")).toBe(
      "PUT /channels/123456789012345678/messages/:id/reactions/:emoji/@me",
    )
    expect(majorOf("/channels/1/messages/2")).toBe("/channels/1")
    expect(majorOf("/webhooks/1/tok/messages/@original")).toBe("/webhooks/1/tok")
    expect(majorOf("/users/@me")).toBe("global")
  })

  test("two routes Discord puts in one bucket wait for each other once the bucket is known", async () => {
    const { log, rest, stop } = server((path) => ({
      status: 204,
      headers: {
        "x-ratelimit-bucket": "shared",
        "x-ratelimit-remaining": path.endsWith("/b") ? "0" : "5",
        "x-ratelimit-reset-after": "0.08",
      },
    }))
    try {
      await rest.request("POST", "/channels/1/a")
      await rest.request("POST", "/channels/1/b") // exhausts the shared bucket
      const started = Date.now()
      await rest.request("POST", "/channels/1/a") // another route, same bucket: it waits
      expect(Date.now() - started).toBeGreaterThanOrEqual(60)
      // the same bucket for another channel is its own
      const other = Date.now()
      await rest.request("POST", "/channels/2/a")
      expect(Date.now() - other).toBeLessThan(60)
      expect(log).toHaveLength(4)
    } finally {
      stop()
    }
  })

  test("a 429 holds its bucket for the others queued on it, and is reported", async () => {
    const seen: RateLimitInfo[] = []
    const { rest, stop } = server((_path, n) =>
      n === 1
        ? { status: 429, headers: { "x-ratelimit-scope": "user" }, body: { retry_after: 0.05, global: false } }
        : { status: 204 },
    )
    rest.onRateLimit = (info) => seen.push(info)
    try {
      await rest.request("POST", "/channels/1/messages")
      expect(seen).toMatchObject([{ route: "POST /channels/1/messages", retryAfter: 50, global: false, scope: "user" }])
      expect(rest.invalidRequests).toBe(1)
    } finally {
      stop()
    }
  })

  test("a shared-scope 429 does not count against the bot", async () => {
    const { rest, stop } = server((_p, n) =>
      n === 1
        ? { status: 429, headers: { "x-ratelimit-scope": "shared" }, body: { retry_after: 0.01 } }
        : { status: 204 },
    )
    try {
      await rest.request("POST", "/channels/1/messages")
      expect(rest.invalidRequests).toBe(0)
    } finally {
      stop()
    }
  })

  test("the global limit spreads a burst over seconds, interaction callbacks aside", async () => {
    const { rest, stop } = server(() => ({ status: 204 }))
    rest.globalLimit = 5
    try {
      const started = Date.now()
      await Promise.all(Array.from({ length: 8 }, (_, i) => rest.request("POST", `/channels/${i}/messages`)))
      expect(Date.now() - started).toBeGreaterThanOrEqual(900)
      const quick = Date.now()
      await Promise.all(Array.from({ length: 8 }, (_, i) => rest.request("POST", `/interactions/${i}/tok/callback`)))
      expect(Date.now() - quick).toBeLessThan(500)
    } finally {
      stop()
    }
  })

  test("too many refused requests pause requests before Discord would ban the IP", async () => {
    const warnings: string[] = []
    const { rest, stop } = server(() => ({ status: 403, body: { message: "Missing Access", code: 50001 } }))
    rest.invalidLimit = 4
    rest.onWarning = (m) => warnings.push(m)
    try {
      for (let i = 0; i < 4; i++) await rest.request("GET", "/guilds/1/bans").catch(() => {})
      await expect(rest.request("GET", "/guilds/1")).rejects.toThrow("paused")
      expect(warnings).toHaveLength(2)
    } finally {
      stop()
    }
  })
})

describe("tenant quotas", () => {
  const home = { guild: "400" }

  test("requests per minute", () => {
    const q = new Quotas({ requests: 2 })
    q.request(home)
    q.request(home)
    expect(() => q.request(home)).toThrow(DefeatError)
    // another guild has its own
    q.request({ guild: "401" })
    expect(q.used(home, "requests")).toBe(2)
  })

  test("runs at once", () => {
    const q = new Quotas({ runs: 1 })
    const leave = q.enter(home)
    expect(() => q.enter(home)).toThrow("running 1 times at once")
    leave()
    leave()
    expect(q.used(home, "runs")).toBe(0)
    q.enter(home)()
  })

  test("stored keys and bytes, with expired keys counted again before refusing", async () => {
    const base = memoryStore()
    const every = Quotas.recountEvery
    // every refused write counts again here; the default spaces counts out
    Quotas.recountEvery = 0
    const q = new Quotas({ storeKeys: 2, storeBytes: 1000 })
    const store = q.limitStore(base, home)
    await store.set("a", 1)
    await store.set("b", "x", 20)
    await expect(Promise.resolve().then(() => store.set("c", 1))).rejects.toThrow("would store more")
    // overwriting a key adds none
    await store.set("a", 2)
    await sleep(40)
    // b expired: counting again makes room
    await store.set("c", 1)
    expect(q.used(home, "storeKeys")).toBe(2)
    await store.delete("c")
    expect(q.used(home, "storeKeys")).toBe(1)
    await expect(Promise.resolve().then(() => store.set("big", "y".repeat(2000)))).rejects.toThrow("bytes")
    Quotas.recountEvery = every
  })

  test("a sandboxed client refuses a guild's request past its quota, and scripts can read their use", async () => {
    const { discord, client } = await start(
      [{ name: "q", code: "$sandboxUsage[requests]/$sandboxLimit[requests] $sendMessage[200;a]$sendMessage[200;b]" }],
      { sandbox: true, tenantLimits: { requests: 2 } },
    )
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", type: 0, guild_id: "400" }],
    })
    await waitFor(() => client.cache.raw.guilds.size === 1)
    discord.message("!q")
    await waitFor(() => discord.posts.length >= 2)
    await sleep(50)
    // a and b used the two requests: the reply itself was refused
    expect(discord.posts.map((p) => p.body.content)).toEqual(["a", "b"])
  })
})
