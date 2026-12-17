import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DefeatClient } from "@/discord"
import { Gateway } from "@/discord/gateway"
import { Rest } from "@/discord/rest"
import { fakeDiscord, start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const opened = (g: Gateway) => (g as unknown as { ws?: WebSocket }).ws?.readyState === WebSocket.OPEN

const twoGuilds = (commands: { name: string; code: string }[], extra = {}) =>
  start(commands, { sandbox: true, ...extra }).then(async (s) => {
    s.discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [
        { id: "200", name: "general", type: 0, guild_id: "400" },
        { id: "500", name: "voice", type: 2, guild_id: "400" },
      ],
    })
    s.discord.dispatch("GUILD_CREATE", {
      id: "401",
      name: "Other",
      roles: [],
      members: [],
      channels: [
        { id: "201", name: "other", type: 0, guild_id: "401" },
        { id: "501", name: "voice", type: 2, guild_id: "401" },
      ],
    })
    await waitFor(() => s.client.cache.raw.guilds.size === 2)
    return s
  })

const op4 = (discord: ReturnType<typeof fakeDiscord>, guild: string) =>
  discord.received.filter((p) => p.op === 4 && (p.d as { guild_id?: string }).guild_id === guild)

describe("round 7: login and destroy", () => {
  test("destroy() while login() waits for /gateway/bot leaves no shard behind", async () => {
    const discord = fakeDiscord()
    const client = new DefeatClient({ token: "t", api: discord.api, reconnectDelay: 10, onError: () => {} })
    try {
      const login = client.login().then(
        () => "resolved",
        () => "rejected",
      )
      client.destroy()
      expect(await login).toBe("rejected")
      await sleep(200)
      expect(discord.received.filter((p) => p.op === 2)).toHaveLength(0)
      expect(client.gateways).toHaveLength(0)
    } finally {
      client.destroy()
      discord.stop()
    }
  })

  test("login(), destroy(), login() opens one session", async () => {
    const discord = fakeDiscord()
    const client = new DefeatClient({ token: "t", api: discord.api, reconnectDelay: 10, onError: () => {} })
    try {
      client.login().catch(() => {})
      client.destroy()
      await client.login()
      await sleep(300)
      expect(client.gateways).toHaveLength(1)
      expect(discord.received.filter((p) => p.op === 2)).toHaveLength(1)
    } finally {
      client.destroy()
      discord.stop()
    }
  })

  test("destroy() before every shard is READY settles login()", async () => {
    const discord = fakeDiscord()
    discord.routes.set("GET /gateway/bot", () => ({
      url: discord.api.replace("http", "ws").replace("/api", "/gateway"),
      session_start_limit: { max_concurrency: 1 },
    }))
    const client = new DefeatClient({ token: "t", api: discord.api, shards: 2, reconnectDelay: 10, onError: () => {} })
    try {
      const login = client.login().then(
        () => "resolved",
        () => "rejected",
      )
      await waitFor(() => discord.received.some((p) => p.op === 2))
      client.destroy()
      expect(await Promise.race([login, sleep(1000).then(() => "pending")])).toBe("rejected")
    } finally {
      client.destroy()
      discord.stop()
    }
  })

  test("logging in again after destroy() loads the command folder once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "relogin-"))
    writeFileSync(join(dir, "ping.ds"), "pong")
    const { discord, client } = await start(dir)
    client.destroy()
    await client.login()
    expect(client.commands).toHaveLength(1)
    discord.message("!ping")
    await waitFor(() => discord.posts.length === 1)
    await sleep(100)
    expect(discord.posts).toHaveLength(1)
  })
})

describe("round 7: gateway", () => {
  test("an invalid session that may resume backs off instead of reconnecting in a tight loop", async () => {
    let connections = 0
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        open: (ws) => {
          connections++
          ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))
        },
        message: (ws, raw) => {
          const p = JSON.parse(String(raw)) as { op: number }
          if (p.op === 2) {
            const d = { session_id: "s", resume_gateway_url: `ws://localhost:${server.port}` }
            ws.send(JSON.stringify({ op: 0, s: 1, t: "READY", d }))
            ws.send(JSON.stringify({ op: 7, d: null }))
          }
          if (p.op === 6) ws.send(JSON.stringify({ op: 9, d: true }))
        },
      },
    })
    const gateway = new Gateway({
      token: "t",
      intents: 0,
      url: `ws://localhost:${server.port}`,
      onDispatch: () => {},
      onError: () => {},
      reconnectDelay: 100,
    })
    try {
      gateway.connect()
      await sleep(500)
      expect(connections).toBeLessThan(6)
    } finally {
      gateway.destroy()
      server.stop(true)
    }
  })

  test("no span of commandWindow ms carries more than commandsPerWindow commands", async () => {
    const times: number[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        open: (ws) => void ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } })),
        message: (_ws, raw) => {
          if ((JSON.parse(String(raw)) as { op: number }).op === 3) times.push(performance.now())
        },
      },
    })
    const before = [Gateway.commandsPerWindow, Gateway.commandWindow] as const
    Gateway.commandsPerWindow = 3
    Gateway.commandWindow = 300
    const gateway = new Gateway({
      token: "t",
      intents: 0,
      url: `ws://localhost:${server.port}`,
      onDispatch: () => {},
      onError: () => {},
    })
    try {
      gateway.connect()
      await waitFor(() => opened(gateway))
      await sleep(50)
      gateway.send(3, { n: 0 })
      await sleep(270)
      for (let i = 1; i <= 5; i++) gateway.send(3, { n: i })
      await waitFor(() => times.length === 6, 2000)
      const worst = Math.max(...times.map((t) => times.filter((u) => u >= t && u - t < 290).length))
      expect(worst).toBeLessThanOrEqual(3)
    } finally {
      gateway.destroy()
      server.stop(true)
      ;[Gateway.commandsPerWindow, Gateway.commandWindow] = before
    }
  })

  test("no command reaches the gateway before identify", async () => {
    const ops: number[] = []
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        open: (ws) =>
          void setTimeout(() => ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } })), 100),
        message: (_ws, raw) => void ops.push((JSON.parse(String(raw)) as { op: number }).op),
      },
    })
    const gateway = new Gateway({
      token: "t",
      intents: 0,
      url: `ws://localhost:${server.port}`,
      onDispatch: () => {},
      onError: () => {},
    })
    try {
      gateway.connect()
      await waitFor(() => opened(gateway))
      gateway.send(4, { guild_id: "1", channel_id: null })
      await waitFor(() => ops.includes(4))
      expect(ops.slice(0, 2)).toEqual([2, 4])
    } finally {
      gateway.destroy()
      server.stop(true)
    }
  })
})

describe("round 7: REST", () => {
  test("a global 429 does not hold interaction callbacks", async () => {
    let first = true
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname.startsWith("/channels/") && first) {
          first = false
          return Response.json(
            { retry_after: 3, global: true },
            { status: 429, headers: { "x-ratelimit-scope": "global" } },
          )
        }
        return new Response(null, { status: 204 })
      },
    })
    const rest = new Rest("t", `http://localhost:${server.port}`)
    try {
      const blocked = rest.request("POST", "/channels/1/messages", {}).catch(() => {})
      await sleep(100)
      const t0 = performance.now()
      await rest.request("POST", "/interactions/123456789012345678/tok/callback", { type: 6 })
      expect(performance.now() - t0).toBeLessThan(1000)
      await blocked
    } finally {
      server.stop(true)
    }
  }, 10_000)
})

describe("round 7: sandbox", () => {
  test("one guild's gateway commands cannot hold back another guild's", async () => {
    const { discord, errors } = await twoGuilds([
      { name: "spam", code: "$loop[300;$leaveVC]ok" },
      { name: "leave", code: "$leaveVC" },
    ])
    discord.message("!spam")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("gateway commands")
    expect(op4(discord, "400").length).toBeLessThanOrEqual(20)
    discord.dispatch("MESSAGE_CREATE", {
      id: "101",
      channel_id: "201",
      guild_id: "401",
      content: "!leave",
      author: { id: "302", username: "x" },
    })
    await waitFor(() => op4(discord, "401").length === 1)
  })

  test("$joinVC cannot join a voice channel of another guild", async () => {
    const { discord, errors } = await twoGuilds([{ name: "join", code: "$joinVC[501]joined" }])
    discord.message("!join")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("Channel 501 is outside this script's sandbox")
    expect(op4(discord, "400")).toHaveLength(0)
  })

  test("a schedule's name and channel are bounded", async () => {
    const { discord, client } = await twoGuilds([
      { name: "long", code: "$try[$schedule[$repeat[a;2000000];1h;x];$error]" },
      { name: "channel", code: "$useChannel[$repeat[1;300]x]$try[$schedule[n;1h;x];$error]" },
    ])
    discord.message("!long")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toContain("the name is longer than 200 characters")
    discord.message("!channel")
    await sleep(200)
    expect(await client.baseStore.list("schedule:")).toHaveLength(0)
  })

  test("a DM's scripts see only their own DM channel", async () => {
    const { discord } = await twoGuilds([
      { name: "hi", code: "hello" },
      { name: "t", code: "ids:$channelIDs[,]" },
    ])
    discord.routes.set("GET /channels/9", { id: "9", type: 1, recipients: [{ id: "301", username: "alice" }] })
    discord.routes.set("GET /channels/10", { id: "10", type: 1, recipients: [{ id: "302", username: "bob" }] })
    const dm = (channel: string, content: string, author: string) =>
      discord.dispatch("MESSAGE_CREATE", {
        id: `m${channel}`,
        channel_id: channel,
        content,
        author: { id: author, username: "u" },
      })
    dm("9", "!hi", "301")
    await waitFor(() => discord.posts.length === 1)
    dm("10", "!t", "302")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts[1]?.body.content).not.toContain("9")
  })

  test("refused webhook and invite lookups count against the guild's invalidRequests", async () => {
    const real = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/webhooks/555")
        ? new Response(JSON.stringify({ message: "Missing Permissions", code: 50013 }), { status: 403 })
        : real(input as never, init)) as typeof fetch
    try {
      const { discord } = await twoGuilds([
        { name: "t", code: "$loop[5;$webhookDelete[555]]$sandboxUsage[invalidRequests]" },
      ])
      discord.message("!t")
      await waitFor(() => discord.posts.length === 1)
      expect(discord.posts[0]?.body.content).toBe("5")
    } finally {
      globalThis.fetch = real
    }
  })
})

describe("round 7: voice guards", () => {
  test("$joinVC and $leaveVC refuse a guild whose voice an extension holds", async () => {
    const { discord, client, errors } = await start([
      { name: "join", code: "$joinVC[500]joined" },
      { name: "leave", code: "$leaveVC" },
    ])
    client.voiceGuards.add((guild) => (guild === "400" ? "DefeatMusic" : undefined))
    discord.message("!join")
    discord.message("!leave")
    await waitFor(() => errors.length === 2)
    expect(String(errors[0])).toContain(
      "$joinVC: the bot is in a voice channel in this server through DefeatMusic, leave it there first",
    )
    expect(String(errors[1])).toContain("$leaveVC: the bot is in a voice channel in this server through DefeatMusic")
    expect(op4(discord, "400")).toHaveLength(0)
  })
})
