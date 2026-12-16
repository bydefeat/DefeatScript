import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ServerWebSocket } from "bun"
import { DefeatError, defineFunction } from "@/core"
import { DefeatClient } from "@/discord"
import { Cache } from "@/discord/cache"
import { importFresh } from "@/discord/commands/fresh"
import { discord as data } from "@/discord/data"
import { Gateway } from "@/discord/gateway"
import { notify } from "@/discord/interactions"
import { Rest } from "@/discord/rest"
import { VoiceConnection } from "@/discord/voice"
import { reply, start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Fake = Awaited<ReturnType<typeof start>>["discord"]

const home = (discord: Fake, extra: Record<string, unknown> = {}) =>
  discord.dispatch("GUILD_CREATE", {
    id: "400",
    name: "Home",
    roles: [{ id: "400", permissions: "1024", position: 0 }],
    channels: [{ id: "200", type: 0, guild_id: "400" }],
    ...extra,
  })

const member = (id: string, roles: string[] = [], nick?: string) => ({
  user: { id, username: `u${id}` },
  roles,
  nick,
  joined_at: "2024-01-01T00:00:00.000Z",
})

const sum = defineFunction({ name: "$sum", args: [], run: () => "mine" })

describe("extensions", () => {
  test("replacing a function that is not listed in overrides is reported, not refused", () => {
    const errors: unknown[] = []
    const client = new DefeatClient({
      token: "t",
      extensions: [{ name: "db", functions: [sum] }],
      onError: (e) => errors.push(e),
    })
    expect(client.registry.get("$sum")).toBe(sum)
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("db")
    expect(String(errors[0])).toContain("$sum")
  })

  test("listed overrides replace quietly", () => {
    const errors: unknown[] = []
    const client = new DefeatClient({
      token: "t",
      extensions: [{ name: "db", functions: [{ name: "m", functions: [sum] }], overrides: ["$sum"] }],
      onError: (e) => errors.push(e),
    })
    expect(client.registry.get("$sum")).toBe(sum)
    expect(errors).toEqual([])
  })

  test("setup runs once however often login is called, destroy runs once on client.destroy", async () => {
    let setups = 0
    let destroys = 0
    const ext = {
      name: "x",
      setup: () => {
        setups++
      },
      destroy: async () => {
        destroys++
      },
    }
    const { client } = await start([], { extensions: [ext] })
    await client.login()
    expect(setups).toBe(1)
    expect(client.gateways).toHaveLength(1)
    client.destroy()
    client.destroy()
    expect(destroys).toBe(1)
  })
})

describe("login", () => {
  test("a failed command sync is reported and login still resolves", async () => {
    const { client, errors } = await start([], { applicationCommands: join(tmpdir(), "defeat-missing-commands-dir") })
    expect(client.readyAt).toBeDefined()
    expect(errors.length).toBe(1)
  })

  test("login gives up when the gateway never sends READY", async () => {
    const server: ReturnType<typeof Bun.serve> = Bun.serve({
      port: 0,
      fetch(req, srv): Response | undefined {
        const url = new URL(req.url)
        if (url.pathname === "/api/gateway/bot")
          return Response.json({
            url: `ws://localhost:${server.port}/gateway`,
            session_start_limit: { max_concurrency: 1 },
          })
        return srv.upgrade(req, { data: undefined }) ? undefined : new Response(null, { status: 404 })
      },
      websocket: {
        open: (ws) => {
          ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))
        },
        message() {},
      },
    })
    const client = new DefeatClient({ token: "t", api: `http://localhost:${server.port}/api`, loginTimeout: 150 })
    try {
      await expect(client.login()).rejects.toThrow("READY")
      expect(client.gateways).toHaveLength(0)
    } finally {
      client.destroy()
      server.stop(true)
    }
  })

  test("close code 4014 names the privileged intents the bot asked for", async () => {
    const { discord, errors } = await start([
      { type: "guildMemberUpdate", code: "" },
      { name: "x", code: "" },
    ])
    discord.sockets.at(-1)?.close(4014, "Disallowed intent(s)")
    await waitFor(() => errors.length > 0)
    expect(String(errors[0])).toContain("GuildMembers")
    expect(String(errors[0])).toContain("MessageContent")
    expect(String(errors[0])).not.toContain("GuildPresences")
  })
})

describe("interactions", () => {
  test("the reply to an interaction counts against the guild's sandbox quota", async () => {
    const { discord, client } = await start([{ type: "interactionCreate", code: "hi" }], { sandbox: true })
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.dispatch("INTERACTION_CREATE", {
      id: "9",
      application_id: "1",
      token: "tok",
      type: 3,
      guild_id: "400",
      channel_id: "200",
      member: { user: { id: "300", username: "vani" } },
      message: { id: "55", channel_id: "200" },
      data: { custom_id: "b", component_type: 2 },
    })
    await waitFor(() => discord.requests.some((r) => r.path === "/interactions/9/tok/callback"))
    expect(client.quotas.used({ guild: "400" }, "requests")).toBe(1)
  })

  test("$awaitMessage skips the bot's own messages and users outside restrictions", async () => {
    const { discord, client } = await start([{ name: "ask", code: "$awaitMessage[200;m;true==true;1s]" }], {
      restrictions: { userIDs: ["300"] },
    })
    discord.message("!ask")
    await sleep(50)
    notify(client, "MESSAGE_CREATE", { id: "6", channel_id: "200", author: { id: "1" } })
    notify(client, "MESSAGE_CREATE", { id: "7", channel_id: "200", author: { id: "999" } })
    notify(client, "MESSAGE_CREATE", { id: "8", channel_id: "200", author: { id: "300" } })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("8")
  })

  test("$awaitComponent skips users outside restrictions", async () => {
    const { discord, client } = await start(
      [{ name: "wait", code: "$awaitComponent[200;55;true==true;$interactionUpdate[got];1s]" }],
      { restrictions: { userIDs: ["300"] } },
    )
    discord.message("!wait")
    await sleep(50)
    const click = (id: string, user: string) => {
      discord.routes.set(`POST /interactions/${id}/tok/callback`, null)
      notify(client, "INTERACTION_CREATE", {
        id,
        application_id: "1",
        token: "tok",
        type: 3,
        guild_id: "400",
        channel_id: "200",
        member: { user: { id: user } },
        message: { id: "55" },
        data: { custom_id: "b", component_type: 2 },
      })
    }
    click("10", "999")
    click("11", "300")
    await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
    expect(discord.requests.filter((r) => r.path.startsWith("/interactions/")).map((r) => r.path)).toEqual([
      "/interactions/11/tok/callback",
    ])
  })
})

describe("member and message cache", () => {
  test("$oldMember, addedRoles and removedRoles use the cached member", async () => {
    const { discord } = await start([
      {
        type: "guildMemberUpdate",
        code: "$sendMessage[200;$newMember[addedRoles;,]|$newMember[removedRoles;,]|$oldMember[nickname]]",
      },
    ])
    home(discord, { members: [member("300", ["10"], "old")] })
    discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("300", ["20"], "new") })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("20|10|old")
  })

  test("addedRoles is empty instead of every role when the old member is unknown", async () => {
    const { discord } = await start([
      { type: "guildMemberUpdate", code: "$sendMessage[200;[$newMember[addedRoles;,]]]" },
    ])
    home(discord)
    discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("301", ["20", "21"]) })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("[]")
  })

  test("$oldMessage holds the message before the edit", async () => {
    const { discord } = await start([{ type: "messageUpdate", code: "$oldMessage[content]>$newMessage[content]" }])
    discord.message("first")
    await sleep(30)
    discord.dispatch("MESSAGE_UPDATE", {
      id: "100",
      channel_id: "200",
      guild_id: "400",
      content: "second",
      author: { id: "300", username: "vani" },
    })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("first>second")
  })

  test("the caches stay within their caps", () => {
    const before = [Cache.maxMembers, Cache.maxMessages]
    Cache.maxMembers = 2
    Cache.maxMessages = 2
    try {
      const cache = new Cache()
      for (const id of ["1", "2", "3"]) {
        cache.update("GUILD_MEMBER_ADD", { guild_id: "400", ...member(id) })
        cache.update("MESSAGE_CREATE", { id, channel_id: "200", content: id, author: { id } })
      }
      expect(cache.previous("GUILD_MEMBER_UPDATE", { guild_id: "400", user: { id: "1" } })).toBeUndefined()
      expect(cache.previous("GUILD_MEMBER_UPDATE", { guild_id: "400", user: { id: "3" } })).toBeDefined()
      expect(cache.previous("MESSAGE_UPDATE", { id: "1" })).toBeUndefined()
      expect(cache.previous("MESSAGE_UPDATE", { id: "3" })).toBeDefined()
    } finally {
      ;[Cache.maxMembers, Cache.maxMessages] = before as [number, number]
    }
  })

  test("guild members follow joins and leaves instead of the GUILD_CREATE snapshot", async () => {
    const { discord } = await start([{ name: "ids", code: "$guildMemberIDs[400;,]" }])
    home(discord, { members: [member("300"), member("301")] })
    discord.dispatch("GUILD_MEMBER_REMOVE", { guild_id: "400", user: { id: "301" } })
    discord.dispatch("GUILD_MEMBER_ADD", { guild_id: "400", ...member("302") })
    await sleep(30)
    expect((await reply(discord, "!ids"))?.content).toBe("300,302")
  })

  test("guildMemberAvailable fires for a member update of a member that was not cached", async () => {
    const { discord } = await start([{ type: "guildMemberAvailable", code: "$sendMessage[200;$newMember[id]]" }])
    home(discord, { members: [member("300")] })
    discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("300", ["1"]) })
    discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("303") })
    await waitFor(() => discord.posts.length === 1)
    await sleep(50)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["303"])
  })
})

describe("rest", () => {
  test("a DELETE whose retry answers 404 counts as done", async () => {
    let calls = 0
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response(null, { status: calls++ === 0 ? 503 : 404 }),
    })
    try {
      const rest = new Rest("t", `http://localhost:${server.port}`)
      await expect(rest.request("DELETE", "/channels/1/messages/2")).resolves.toBeUndefined()
      expect(calls).toBe(2)
      calls = 1
      await expect(rest.request("DELETE", "/channels/1/messages/2")).rejects.toThrow("404")
    } finally {
      server.stop(true)
    }
  })

  test("a slash in the query string is allowed", async () => {
    const server = Bun.serve({ port: 0, fetch: (req) => Response.json({ url: new URL(req.url).search }) })
    try {
      const rest = new Rest("t", `http://localhost:${server.port}`)
      expect(await rest.request("GET", "/guilds/1/members/search?query=a/b")).toEqual({ url: "?query=a/b" })
      expect(await rest.request("GET", "/guilds/1/members/search?query=a%2Fb")).toEqual({ url: "?query=a%2Fb" })
      await expect(rest.request("GET", "/guilds/1/../x?query=a/b")).rejects.toThrow("Invalid Discord API path")
    } finally {
      server.stop(true)
    }
  })
})

describe("gateway", () => {
  test("commands beyond the per-minute budget wait for the next window", async () => {
    const before = [Gateway.commandsPerWindow, Gateway.commandWindow]
    Gateway.commandsPerWindow = 3
    Gateway.commandWindow = 300
    try {
      const { discord, client } = await start([])
      for (let i = 0; i < 5; i++) client.gatewaySend(3, { since: null, activities: [], status: "online", afk: i })
      await sleep(100)
      expect(discord.received.filter((p) => p.op === 3)).toHaveLength(3)
      await waitFor(() => discord.received.filter((p) => p.op === 3).length === 5, 1000)
    } finally {
      ;[Gateway.commandsPerWindow, Gateway.commandWindow] = before as [number, number]
    }
  })
})

describe("modules", () => {
  test("$eval reports compile errors as DefeatError and runs unsafe code only when asked", async () => {
    const { discord, errors } = await start(
      [
        { name: "bad", code: "$eval[$message]" },
        { name: "on", code: "$eval[$message;true]" },
        { name: "off", code: "$try[$eval[$message];$error]" },
      ],
      { allowUnsafe: true },
    )
    discord.message("!bad $notAFunction")
    await waitFor(() => errors.length === 1)
    expect(errors[0]).toBeInstanceOf(DefeatError)
    expect((await reply(discord, "!on $djsEval[1+1]"))?.content).toBe("2")
    expect((await reply(discord, "!off $djsEval[1+1]"))?.content).toContain("unsafe")
  })

  test("failed requests are recorded for $lastError", async () => {
    const { discord } = await start([
      { name: "e", code: "$createScheduledEvent[400;n;;External;2030-01-01T00:00:00Z]|$lastError[status]" },
      { name: "a", code: "$applicationCommandID[x]|$lastError[status]" },
    ])
    expect((await reply(discord, "!e"))?.content).toEndWith("|404")
    expect((await reply(discord, "!a"))?.content).toBe("|404")
  })

  test("lists without a separator are arrays everywhere", async () => {
    const { discord } = await start([{ name: "r", code: "$memberRoles[400;300]/$channelIDs" }])
    home(discord)
    discord.routes.set("GET /guilds/400/members/300", member("300", ["10", "11"]))
    await sleep(30)
    expect((await reply(discord, "!r"))?.content).toBe('["10","11"]/["200"]')
  })

  test("$channelMembers reads every page of members", async () => {
    const { discord, errors } = await start([{ name: "m", code: "$let[m;$channelMembers[200]]$arrayLength[m]" }])
    home(discord)
    discord.routes.set("GET /guilds/400/members", (url: URL) =>
      url.searchParams.get("after")
        ? [member("5000")]
        : Array.from({ length: 1000 }, (_, i) => member(String(1000 + i))),
    )
    await sleep(30)
    const out = await reply(discord, "!m").catch((e) => {
      throw new Error(String(errors[0] ?? e))
    })
    expect(out?.content).toBe("1001")
  })

  test("$addTextDisplay in a modal leaves the message flags alone", async () => {
    const seenFlags: number[] = []
    const flags = defineFunction({
      name: "$containerFlags",
      run: (ctx) => {
        seenFlags.push(data(ctx).container.flags)
      },
    })
    const { discord } = await start(
      [{ type: "interactionCreate", code: "$modal[f;T]$addTextDisplay[hi]$containerFlags" }],
      {
        functions: [flags],
      },
    )
    let seen: unknown
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.dispatch("INTERACTION_CREATE", {
      id: "9",
      application_id: "1",
      token: "tok",
      type: 2,
      guild_id: "400",
      channel_id: "200",
      member: { user: { id: "300" } },
      data: { name: "x", type: 1 },
    })
    await waitFor(() => {
      seen = discord.requests.find((r) => r.path === "/interactions/9/tok/callback")?.body
      return seen !== undefined
    })
    expect(seen).toMatchObject({ type: 9, data: { components: [{ type: 10, content: "hi" }] } })
    expect(seenFlags).toEqual([0])
  })

  test("ban, unban, isBanned, dm and voice setters default to the context user", async () => {
    const { discord } = await start([{ name: "b", code: "$isBanned[;]$ban[;]$unban[;]$setVoiceMute[;]$dm[;hi]" }])
    discord.routes.set("POST /users/@me/channels", { id: "700" })
    await reply(discord, "!b", 1)
    await sleep(30)
    const paths = discord.requests.map((r) => `${r.method} ${r.path}`)
    expect(paths).toContain("GET /guilds/400/bans/300")
    expect(paths).toContain("PUT /guilds/400/bans/300")
    expect(paths).toContain("DELETE /guilds/400/bans/300")
    expect(paths).toContain("PATCH /guilds/400/members/300")
    expect(discord.requests.find((r) => r.path === "/users/@me/channels")?.body).toEqual({ recipient_id: "300" })
  })

  test("channel and system channel flags are read by their names", async () => {
    const { discord } = await start([{ name: "f", code: "$channelFlags[201;,]/$guildSystemChannelFlags[400;,]" }])
    home(discord, {
      system_channel_flags: 1 | 8,
      channels: [
        { id: "200", type: 0, guild_id: "400" },
        { id: "201", type: 15, guild_id: "400", flags: 2 | 2097152 },
      ],
    })
    await sleep(30)
    expect((await reply(discord, "!f"))?.content).toBe(
      "Pinned,IsSpoilerChannel/SuppressJoinNotifications,SuppressJoinNotificationReplies",
    )
  })

  test("permission overwrites added in a forked run reach $createChannel", async () => {
    const { discord } = await start([
      {
        name: "c",
        code: "$async[$addPermissionOverwrite[500;+ViewChannel]]$wait[50ms]$createChannel[400;n;GuildText]",
      },
    ])
    home(discord)
    discord.routes.set("POST /guilds/400/channels", { id: "900", type: 0 })
    discord.message("!c")
    await waitFor(() => discord.requests.some((r) => r.path === "/guilds/400/channels"))
    const body = discord.requests.find((r) => r.path === "/guilds/400/channels")?.body as Record<string, unknown>
    expect(body.permission_overwrites).toEqual([{ id: "500", type: 1, allow: "1024", deny: "0" }])
  })

  test("$deleteGuild is an admin function and $leaveGuild replaces the $guildLeave getter", async () => {
    expect(
      () => new DefeatClient({ token: "t", sandbox: true, commands: [{ name: "d", code: "$deleteGuild[1]" }] }),
    ).toThrow("sandbox")
    const { discord } = await start([{ name: "l", code: "$leaveGuild[401]/$guildLeave[402]" }])
    discord.routes.set("DELETE /users/@me/guilds/401", null)
    discord.routes.set("DELETE /users/@me/guilds/402", null)
    expect((await reply(discord, "!l"))?.content).toBe("true/true")
    expect(discord.requests.filter((r) => r.method === "DELETE").map((r) => `${r.method} ${r.path}`)).toEqual([
      "DELETE /users/@me/guilds/401",
      "DELETE /users/@me/guilds/402",
    ])
  })
})

describe("reload", () => {
  test("reloading a command file keeps one module in Bun's cache", async () => {
    const dir = mkdtempSync(join(tmpdir(), "defeat-fresh-"))
    const path = join(dir, "cmd.mjs")
    for (let i = 0; i < 3; i++) {
      const value = Number("1".repeat(i + 1))
      writeFileSync(path, `export default ${value}`)
      expect(await importFresh<{ default: number }>(path)).toMatchObject({ default: value })
    }
    const cached = Object.keys(createRequire(import.meta.url).cache).filter((k) => k.startsWith(path))
    expect(cached).toEqual([path])
  })
})

describe("voice", () => {
  test("DAVE uses the channel being joined, even before its voice state arrives", async () => {
    const sent: unknown[] = []
    const client = {
      user: { id: "1" },
      gatewaySend: (_op: number, d: unknown) => sent.push(d),
      report: () => {},
      netPolicy: {},
    } as unknown as DefeatClient
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req, { data: undefined }) ? undefined : new Response(null)),
      websocket: { message() {}, open(_ws: ServerWebSocket<unknown>) {} },
    })
    const voice = new VoiceConnection(client, "400")
    try {
      voice.onVoiceState({ channel_id: "500", session_id: "s" })
      const joined = voice.join("600", false, false).catch(() => {})
      voice.onVoiceServer({ token: "t", endpoint: `ws://localhost:${server.port}` })
      expect((voice as unknown as { dave: { channelId: string } }).dave.channelId).toBe("600")
      voice.destroy()
      await joined
    } finally {
      server.stop(true)
    }
  })
})
