import { afterEach, describe, expect, test } from "bun:test"
import { Cache } from "@/discord/cache"
import { Gateway } from "@/discord/gateway"
import { DiscordAPIError, Rest } from "@/discord/rest"
import { start, waitFor } from "@/test/harness"

const servers: { stop(force?: boolean): void }[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true)
})

/** An HTTP server answering with the given handler, counting requests by method. */
const serve = (handler: (req: Request, n: number) => Response | Promise<Response>) => {
  let n = 0
  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch: (req) => {
      seen.push(req.method)
      return handler(req, n++)
    },
  })
  servers.push(server)
  return { api: `http://localhost:${server.port}`, seen }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("REST reliability", () => {
  test("retries an idempotent request after a transient server error", async () => {
    const { api, seen } = serve((_, n) => (n === 0 ? new Response("down", { status: 503 }) : Response.json({ ok: 1 })))
    const rest = new Rest("t", api)
    expect(await rest.request<{ ok: number }>("GET", "/users/@me")).toEqual({ ok: 1 })
    expect(seen).toEqual(["GET", "GET"])
  })

  test("never retries a POST, which could run twice", async () => {
    const { api, seen } = serve(() => Response.json({ message: "boom" }, { status: 502 }))
    const rest = new Rest("t", api)
    const error = await rest.request("POST", "/channels/1/messages", { content: "x" }).catch((e) => e)
    expect(error).toBeInstanceOf(DiscordAPIError)
    expect((error as DiscordAPIError).status).toBe(502)
    expect(seen).toEqual(["POST"])
  })

  test("gives up after a bounded number of retries", async () => {
    const { api, seen } = serve(() => new Response("down", { status: 500 }))
    const rest = new Rest("t", api)
    await expect(rest.request("GET", "/gateway")).rejects.toBeInstanceOf(DiscordAPIError)
    expect(seen).toHaveLength(3)
  })

  test("a stalled request times out instead of holding the route forever", async () => {
    const { api, seen } = serve(async (_, n) => {
      if (n === 0) await sleep(500)
      return Response.json({ n })
    })
    const rest = new Rest("t", api)
    rest.timeout = 50
    expect(await rest.request<{ n: number }>("GET", "/users/@me")).toEqual({ n: 1 })
    expect(seen).toHaveLength(2)
    const post = serve(async () => {
      await sleep(500)
      return Response.json({})
    })
    const slow = new Rest("t", post.api)
    slow.timeout = 50
    const error = (await slow.request("POST", "/channels/1/messages", {}).catch((e) => e)) as DiscordAPIError
    expect(error.message).toContain("timed out")
    expect(post.seen).toHaveLength(1)
  })
})

describe("gateway reliability", () => {
  test("a socket that never says Hello is replaced, with a growing delay", async () => {
    const opened: number[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        open: () => void opened.push(performance.now()),
        message: () => {},
      },
    })
    servers.push(server)
    const before = Gateway.helloTimeout
    Gateway.helloTimeout = 30
    const gateway = new Gateway({
      token: "t",
      intents: 0,
      url: `ws://localhost:${server.port}`,
      onDispatch: () => {},
      onError: () => {},
      reconnectDelay: 20,
    })
    try {
      gateway.connect()
      await waitFor(() => opened.length >= 4, 4000)
    } finally {
      gateway.destroy()
      Gateway.helloTimeout = before
    }
    const gaps = opened.slice(1).map((t, i) => t - (opened[i] as number))
    // 30 ms hello wait plus 20·2^n ms backoff (±25%): the third gap is clearly longer than the first
    expect(gaps[2] as number).toBeGreaterThan(gaps[0] as number)
  })

  test("frames that are not JSON are ignored rather than thrown", async () => {
    const { discord, client, errors } = await start([{ name: "ping", code: "pong" }])
    discord.sockets.at(-1)?.send("not json{")
    discord.message("!ping")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("pong")
    expect(errors).toEqual([])
    expect(client.gateways[0]?.ready).toBe(true)
  })
})

type Fake = Awaited<ReturnType<typeof start>>["discord"]

const interact = (discord: Fake, data: Record<string, unknown>, type = 3) => {
  discord.routes.set("POST /interactions/9/tok/callback", null)
  discord.routes.set("PATCH /webhooks/1/tok/messages/@original", { id: "m" })
  discord.routes.set("DELETE /webhooks/1/tok/messages/@original", null)
  discord.routes.set("POST /webhooks/1/tok", { id: "f" })
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300", username: "vani" } },
    data,
  })
}

const calls = (discord: Fake) =>
  discord.requests
    .filter((r) => r.path.startsWith("/interactions/") || r.path.startsWith("/webhooks/"))
    .map((r) => `${r.method} ${r.path}`)

describe("interaction responses", () => {
  test("two handlers for one interaction answer once each, in order, never twice as a first response", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "btn", code: "first" },
      { type: "interactionCreate", name: "btn", code: "second" },
    ])
    interact(discord, { custom_id: "btn", component_type: 2 })
    await waitFor(() => calls(discord).length >= 2)
    await sleep(30)
    expect(calls(discord)).toEqual(["POST /interactions/9/tok/callback", "PATCH /webhooks/1/tok/messages/@original"])
  })

  test("$defer with nothing sent after it removes the thinking message", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "btn", code: "$defer$c[nothing]" }])
    interact(discord, { custom_id: "btn", component_type: 2 })
    await waitFor(() => calls(discord).length >= 2)
    expect(calls(discord)).toEqual(["POST /interactions/9/tok/callback", "DELETE /webhooks/1/tok/messages/@original"])
  })

  test("$defer followed by a reply edits the thinking message and deletes nothing", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "btn", code: "$defer done" }])
    interact(discord, { custom_id: "btn", component_type: 2 })
    await waitFor(() => calls(discord).length >= 2)
    await sleep(30)
    expect(calls(discord)).toEqual(["POST /interactions/9/tok/callback", "PATCH /webhooks/1/tok/messages/@original"])
  })

  test("$defer followed by a follow-up keeps the follow-up", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "btn", code: "$defer$interactionFollowUp[hi]" },
    ])
    interact(discord, { custom_id: "btn", component_type: 2 })
    await waitFor(() => calls(discord).length >= 2)
    await sleep(30)
    expect(calls(discord)).toEqual(["POST /interactions/9/tok/callback", "POST /webhooks/1/tok"])
  })

  test("$defer twice acknowledges once", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "btn", code: "$defer$defer ok" }])
    interact(discord, { custom_id: "btn", component_type: 2 })
    await waitFor(() => calls(discord).length >= 2)
    await sleep(30)
    expect(calls(discord)).toEqual(["POST /interactions/9/tok/callback", "PATCH /webhooks/1/tok/messages/@original"])
  })
})

describe("cache bounds", () => {
  const guild = (presences: unknown[] = []) => ({
    id: "g",
    name: "G",
    channels: [],
    members: [],
    presences,
    roles: [],
  })

  test("presences update in place and offline members are dropped", () => {
    const cache = new Cache()
    cache.update(
      "GUILD_CREATE",
      guild([
        { user: { id: "a" }, status: "online" },
        { user: { id: "b" }, status: "offline" },
      ]),
    )
    const presences = () => (cache.guilds.get("g") as unknown as { presences: { user: { id: string } }[] }).presences
    expect(presences().map((p) => p.user.id)).toEqual(["a"])
    cache.update("PRESENCE_UPDATE", { guild_id: "g", user: { id: "c" }, status: "idle" })
    cache.update("PRESENCE_UPDATE", { guild_id: "g", user: { id: "a" }, status: "dnd" })
    expect(presences().map((p) => p.user.id)).toEqual(["a", "c"])
    cache.update("PRESENCE_UPDATE", { guild_id: "g", user: { id: "a" }, status: "offline" })
    expect(presences().map((p) => p.user.id)).toEqual(["c"])
    cache.update("PRESENCE_UPDATE", { guild_id: "unknown", user: { id: "a" }, status: "online" })
  })

  test("fetched channels are kept within a bound, guild channels are not evicted", () => {
    const cache = new Cache()
    const before = Cache.fetchedChannels
    Cache.fetchedChannels = 3
    try {
      cache.update("GUILD_CREATE", { ...guild(), channels: [{ id: "gc", type: 0 }] })
      for (const id of ["d1", "d2", "d3", "d4", "d5"]) cache.rememberChannel({ id, type: 1 } as never)
      cache.rememberChannel({ id: "gc", type: 0, guild_id: "g" } as never)
      expect([...cache.channels.keys()].sort()).toEqual(["d3", "d4", "d5", "gc"])
      // touching a channel again makes it the newest
      cache.rememberChannel({ id: "d3", type: 1 } as never)
      cache.rememberChannel({ id: "d6", type: 1 } as never)
      expect([...cache.channels.keys()].sort()).toEqual(["d3", "d5", "d6", "gc"])
    } finally {
      Cache.fetchedChannels = before
    }
  })

  test("THREAD_LIST_SYNC caches the threads it lists", () => {
    const cache = new Cache()
    cache.update("GUILD_CREATE", guild())
    cache.update("THREAD_LIST_SYNC", { guild_id: "g", threads: [{ id: "t1", type: 11 }] })
    expect(cache.channels.get("t1")).toMatchObject({ id: "t1", guild_id: "g" })
  })
})
