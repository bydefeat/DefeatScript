import { describe, expect, test } from "bun:test"
import { Quotas } from "@/discord/quota"
import { Rest } from "@/discord/rest"
import { memoryStore, type Store } from "@/store"
import { start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Fake = Awaited<ReturnType<typeof start>>["discord"]

let ids = 0
const click = (discord: Fake, message: string, custom: string, user = "300") => {
  const id = `r4i${++ids}`
  discord.routes.set(`POST /interactions/${id}/tok${id}/callback`, null)
  discord.dispatch("INTERACTION_CREATE", {
    id,
    application_id: "1",
    token: `tok${id}`,
    type: 3,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: user, username: "u" } },
    message: { id: message, channel_id: "200" },
    data: { custom_id: custom, component_type: 2 },
  })
  return id
}

const home = (discord: Fake) =>
  discord.dispatch("GUILD_CREATE", {
    id: "400",
    name: "Home",
    roles: [],
    members: [],
    channels: [{ id: "200", type: 0, guild_id: "400" }],
  })

describe("rest", () => {
  test("a burst sent before the bucket is known still waits when the bucket runs out", async () => {
    // Discord's side: 2 requests per 200 ms, answered with the bucket's headers
    let window = { start: 0, used: 0 }
    let refused = 0
    const s = Bun.serve({
      port: 0,
      fetch: () => {
        const now = Date.now()
        if (now - window.start >= 200) window = { start: now, used: 0 }
        if (window.used >= 2) {
          refused++
          return new Response(JSON.stringify({ retry_after: 0.2, global: false }), {
            status: 429,
            headers: { "content-type": "application/json", "x-ratelimit-scope": "user" },
          })
        }
        window.used++
        const reset = (window.start + 200 - now) / 1000
        return new Response(null, {
          status: 204,
          headers: {
            "x-ratelimit-bucket": "b1",
            "x-ratelimit-limit": "2",
            "x-ratelimit-remaining": String(2 - window.used),
            "x-ratelimit-reset-after": String(reset),
          },
        })
      },
    })
    try {
      const rest = new Rest("t", `http://localhost:${s.port}`)
      await Promise.all(Array.from({ length: 8 }, () => rest.request("POST", "/channels/1/messages")))
      expect(refused).toBe(0)
      expect(rest.invalidRequests).toBe(0)
    } finally {
      s.stop(true)
    }
  })
})

describe("quotas", () => {
  /** The memory store, answering after a tick like a database would */
  const slow = (): Store => {
    const base = memoryStore()
    const later = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 1))
    return {
      ...base,
      get: (k) => later(base.get(k)),
      set: (k, v, ttl) => later(base.set(k, v, ttl)),
      delete: (k) => later(base.delete(k)),
      list: (p) => later(base.list(p)),
    } as Store
  }

  test("writes at once to an async store cannot all pass one check, and are counted once each", async () => {
    const q = new Quotas({ storeKeys: 2 })
    const store = q.limitStore(slow(), { guild: "400" })
    await store.set("first", 1)
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => store.set(`k${i}`, i)))
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(q.used({ guild: "400" }, "storeKeys")).toBe(2)
    await Promise.all(Array.from({ length: 10 }, () => store.set("first", 2)))
    expect(q.used({ guild: "400" }, "storeKeys")).toBe(2)
  })

  test("a guild's refused Discord requests stop its own requests, not the others'", () => {
    const q = new Quotas({ invalidRequests: 2 })
    q.invalid({ guild: "400" })
    q.invalid({ guild: "400" })
    expect(() => q.request({ guild: "400" })).toThrow("refused Discord requests")
    q.request({ guild: "401" })
    expect(q.used({ guild: "400" }, "invalidRequests")).toBe(2)
  })

  test("$schedule is limited per guild under sandbox", async () => {
    const { discord, client } = await start(
      [
        {
          name: "s",
          code: "$try[$loop[3;$schedule[n$get[i];1h;$sendMessage[200;x]];i]]$sandboxUsage[schedules]/$sandboxLimit[schedules]",
        },
      ],
      { sandbox: true, tenantLimits: { schedules: 2 } },
    )
    home(discord)
    await waitFor(() => client.cache.raw.guilds.size === 1)
    discord.message("!s")
    await waitFor(() => discord.posts.length === 1)
    // the third was refused
    expect(discord.posts[0]?.body.content).toBe("2/2")
  })

  test("a guild's Discord refusals are charged to it", async () => {
    const { discord, client } = await start([{ name: "f", code: "$try[$sendMessage[200;x]]done" }], {
      sandbox: true,
    })
    home(discord)
    await waitFor(() => client.cache.raw.guilds.size === 1)
    const real = globalThis.fetch
    globalThis.fetch = ((input: Request | string | URL, init?: RequestInit) =>
      String(input).endsWith("/channels/200/messages") && init?.method === "POST" && !String(init.body).includes("done")
        ? Promise.resolve(Response.json({ message: "Missing Access", code: 50001 }, { status: 403 }))
        : real(input, init)) as typeof fetch
    try {
      discord.message("!f")
      await waitFor(() => discord.posts.some((p) => p.body.content === "done"))
    } finally {
      globalThis.fetch = real
    }
    expect(client.quotas.used({ guild: "400" }, "invalidRequests")).toBe(1)
  })
})

describe("collectors", () => {
  test("a click whose code fails is still acknowledged", async () => {
    const { discord } = await start([
      { name: "col", code: "$let[id;$createComponentCollector[55;;$if[$customID==boom;$jsonParse[{]]ok;5s]]" },
    ])
    discord.message("!col")
    await sleep(30)
    const boom = click(discord, "55", "boom")
    await waitFor(() => discord.requests.some((r) => r.path.startsWith(`/interactions/${boom}/`)))
    const answer = discord.requests.find((r) => r.path.startsWith(`/interactions/${boom}/`))
    expect(answer?.body).toMatchObject({ type: 6 })
  })

  test("slow clicks are answered at once, not one after another", async () => {
    const { discord } = await start([
      { name: "col", code: "$let[id;$createComponentCollector[55;;$wait[300ms]$interactionReply[hi];5s]]" },
    ])
    discord.message("!col")
    await sleep(30)
    const started = Date.now()
    const clicks = [click(discord, "55", "a"), click(discord, "55", "b"), click(discord, "55", "c")]
    await waitFor(() => clicks.every((id) => discord.requests.some((r) => r.path.startsWith(`/interactions/${id}/`))))
    expect(Date.now() - started).toBeLessThan(800)
  })
})

describe("$paginate", () => {
  test("its time running out while a click is handled greys the buttons after that click's answer", async () => {
    const { discord } = await start([{ name: "book", code: "$paginate[200ms;a;$wait[350ms]b]" }])
    discord.message("!book")
    await waitFor(() => discord.posts.length === 1)
    const first = discord.posts[0]?.body as unknown as { components: { components: { custom_id: string }[] }[] }
    const row = first.components[0]
    const id = click(discord, "m1", row?.components[3]?.custom_id as string)
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    const order = discord.requests
      .filter((r) => r.method === "PATCH" || r.path.startsWith(`/interactions/${id}/`))
      .map((r) => r.method)
    expect(order).toEqual(["POST", "PATCH"])
    const patch = discord.requests.find((r) => r.method === "PATCH")
    expect(patch?.path).toBe(`/webhooks/1/tok${id}/messages/@original`)
    const buttons = (patch?.body as { components: { components: { disabled: boolean }[] }[] } | undefined)
      ?.components[0]
    expect(buttons?.components.every((b) => b.disabled)).toBe(true)
  })

  test("an ephemeral paginator nobody turned is greyed through the command's own token", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "open", code: "$ephemeral$paginate[150ms;p1;p2]" },
    ])
    const id = click(discord, "x", "open")
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    const reply = discord.requests.find((r) => r.path.startsWith(`/interactions/${id}/`))
    expect(reply?.body).toMatchObject({ type: 4, data: { flags: 64 } })
    expect(discord.requests.find((r) => r.method === "PATCH")?.path).toBe(`/webhooks/1/tok${id}/messages/@original`)
  })
})

test("login() after destroy() connects again and resolves", async () => {
  const { client, discord } = await start([{ name: "hi", code: "hello" }])
  client.destroy()
  await Promise.race([client.login(), sleep(1500).then(() => Promise.reject(new Error("login never resolved")))])
  expect(client.readyAt).toBeDefined()
  discord.message("!hi")
  await waitFor(() => discord.posts.some((p) => p.body.content === "hello"))
})

test("under sandbox, code of an event with no guild or DM (clientReady) sees no DM", async () => {
  const { discord } = await start(
    [{ type: "clientReady", code: "$let[id;$createMessageCollector[999;;saw $message;5s]]" }],
    { sandbox: true },
  )
  // a DM channel: a sandboxed script may post there, so seeing the message would show
  discord.routes.set("GET /channels/999", { id: "999", type: 1 })
  await sleep(50)
  discord.dispatch("MESSAGE_CREATE", {
    id: "d1",
    channel_id: "999",
    content: "secret",
    author: { id: "300", username: "u" },
  })
  await sleep(80)
  expect(discord.posts.map((p) => p.body.content)).not.toContain("saw secret")
})
