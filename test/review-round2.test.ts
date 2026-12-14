import { describe, expect, test } from "bun:test"
import { start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// the fake gateway's messages come from guild 400, channel 200
const sandboxed = (code: string) =>
  start([{ name: "t", code }], { sandbox: true }).then(async (s) => {
    s.discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [{ user: { id: "300", username: "vani" } }],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    s.discord.dispatch("GUILD_CREATE", {
      id: "401",
      name: "Other",
      roles: [],
      members: [],
      channels: [{ id: "201", name: "other", type: 0, guild_id: "401" }],
    })
    await waitFor(() => s.client.cache.guilds.size === 2)
    return s
  })

const otherGuildMessage = (id: string, content: string) => ({
  id,
  channel_id: "200",
  guild_id: "401",
  content,
  author: { id: "301", username: "x" },
})

describe("sandbox: waiting for events", () => {
  test("an $awaitMessage filter runs as the script's guild, not as the framework", async () => {
    const { discord, errors } = await sandboxed("$awaitMessage[200;m;$ban[401;5]==true;300ms]done")
    discord.message("!t")
    await sleep(30)
    discord.dispatch("MESSAGE_CREATE", {
      id: "101",
      channel_id: "200",
      guild_id: "400",
      content: "hi",
      author: { id: "302" },
    })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.requests.some((r) => r.path === "/guilds/401/bans/5")).toBe(false)
    expect(errors).toHaveLength(0)
  })

  test("events of another guild never reach a sandboxed waiter", async () => {
    const { discord } = await sandboxed("$awaitMessage[200;m;true==true;300ms]")
    discord.message("!t")
    await sleep(30)
    discord.dispatch("MESSAGE_CREATE", otherGuildMessage("102", "spoof"))
    await waitFor(() => discord.posts.length === 1, 1000).catch(() => {})
    // the wait timed out with nothing: the message from guild 401 did not count
    expect(discord.posts.map((p) => p.body.content)).toEqual([])
  })
})

describe("sandbox: the shared user cache", () => {
  test("users cached for another guild are not listed or found", async () => {
    const { discord, client } = await sandboxed("$userIDs[,]|$findUser[victim]")
    client.cache.users.set("7777777777777777777", { id: "7777777777777777777", username: "victim" } as never)
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    const [ids, found] = String(discord.posts[0]?.body.content).split("|")
    expect(ids).not.toContain("7777777777777777777")
    expect(found).not.toBe("7777777777777777777")
  })
})

describe("message functions", () => {
  test("$sendDM takes everything built so far, and nothing of it is sent again in the channel", async () => {
    const { discord } = await start([
      { name: "dm", code: "$poll[Q;1h]$pollAnswer[a]$pollAnswer[b]$reply$sendDM[300]done" },
    ])
    discord.routes.set("POST /users/@me/channels", { id: "900", type: 1 })
    discord.message("!dm")
    await waitFor(() => discord.posts.length === 2)
    const [dm, channel] = discord.posts
    expect(dm?.channel).toBe("900")
    expect(dm?.body.poll).toBeDefined()
    expect(dm?.body.message_reference).toBeUndefined()
    expect(channel?.body.poll).toBeUndefined()
    expect(channel?.body.content).toBe("done")
  })

  test("$editMessage keeps the channel chosen with $useChannel", async () => {
    const { discord } = await start([{ name: "e", code: "$useChannel[777]$editMessage[200;100;edited]final" }])
    discord.routes.set("PATCH /channels/200/messages/100", { id: "100" })
    discord.message("!e")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]).toMatchObject({ channel: "777", body: { content: "truefinal" } })
  })

  test("$messageEmojis counts whole emoji, not their code points", async () => {
    const { discord } = await start([{ name: "e", code: "$messageEmojis[;;,]" }])
    discord.message("!e 👍🏽 🇺🇸 👨‍👩‍👧 © <:x:123456789012345678>")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("👍🏽,🇺🇸,👨‍👩‍👧,<:x:123456789012345678>")
  })

  test("$messageExists with no channel looks in the current one", async () => {
    const { discord } = await start([{ name: "x", code: "$messageExists[;123456789012345678]" }])
    discord.routes.set("GET /channels/200/messages/123456789012345678", { id: "123456789012345678" })
    discord.message("!x")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("true")
  })
})

describe("component functions", () => {
  test("$deleteComponent finds a button inside a container", async () => {
    const { discord } = await start([
      {
        name: "c",
        code: "$addContainer[$addActionRow$addButton[a;A;Primary]$addButton[b;B;Danger]]$deleteComponent[b]",
      },
    ])
    discord.message("!c")
    await waitFor(() => discord.posts.length === 1)
    expect(JSON.stringify(discord.posts[0]?.body.components)).not.toContain('"custom_id":"b"')
    expect(JSON.stringify(discord.posts[0]?.body.components)).toContain('"custom_id":"a"')
  })

  test("$addButtonTo starts a row when the message has none, or when the last one is full", async () => {
    const { discord } = await start([{ name: "b", code: "$addButtonTo[200;100;x;X;Primary]ok" }])
    const full = {
      type: 1,
      components: [1, 2, 3, 4, 5].map((n) => ({ type: 2, style: 1, custom_id: `${n}`, label: "n" })),
    }
    for (const [components, rows] of [
      [[], 1],
      [[full], 2],
    ] as const) {
      discord.requests.length = 0
      discord.routes.set("GET /channels/200/messages/100", { id: "100", channel_id: "200", components })
      discord.routes.set("PATCH /channels/200/messages/100", { id: "100" })
      const before = discord.posts.length
      discord.message("!b")
      await waitFor(() => discord.posts.length === before + 1)
      const patch = discord.requests.find((r) => r.method === "PATCH")?.body as {
        components: { components: unknown[] }[]
      }
      expect(patch.components).toHaveLength(rows)
      expect(JSON.stringify(patch.components.at(-1))).toContain('"custom_id":"x"')
    }
  })

  test("a button without a label sends no empty label", async () => {
    const { discord } = await start([{ name: "b", code: "$addActionRow$addButton[x;;Primary;👍]hi" }])
    discord.message("!b")
    await waitFor(() => discord.posts.length === 1)
    const rowsOf = discord.posts[0]?.body.components as { components: Record<string, unknown>[] }[]
    const btn = rowsOf[0]?.components[0]
    expect(btn).not.toHaveProperty("label")
    expect(btn?.emoji).toBeDefined()
  })
})

describe("guild arguments left empty mean the current guild", () => {
  test("automod, emoji, scheduled event and sticker functions", async () => {
    const { discord } = await start([
      {
        name: "g",
        code: "$deleteAutomodRule[;123456789012345678]$deleteScheduledEvent[;123456789012345678]$deleteEmojis[;123456789012345678]$deleteStickers[;123456789012345678]ok",
      },
    ])
    discord.message("!g")
    await waitFor(() => discord.posts.length === 1)
    const paths = discord.requests.filter((r) => r.method === "DELETE").map((r) => r.path)
    expect(paths.length).toBeGreaterThan(0)
    for (const p of paths) expect(p.startsWith("/guilds/400/")).toBe(true)
  })

  test("$setPostTags with no tags sends an empty list, not [null]", async () => {
    const { discord } = await start([{ name: "p", code: "$setPostTags[123456789012345678;;]ok" }])
    discord.routes.set("PATCH /channels/123456789012345678", { id: "123456789012345678" })
    discord.message("!p")
    await waitFor(() => discord.posts.length === 1)
    const body = discord.requests.find((r) => r.method === "PATCH")?.body as { applied_tags: unknown[] }
    expect(body.applied_tags).toEqual([])
  })
})

describe("runtime: cache, waits and teardown", () => {
  const guild = (id: string) => ({ id, name: "G", channels: [], members: [], roles: [], presences: [] })

  test("a member who leaves no longer shows as present", async () => {
    const { Cache } = await import("@/discord/cache")
    const cache = new Cache()
    cache.update("GUILD_CREATE", guild("g"))
    cache.update("PRESENCE_UPDATE", { guild_id: "g", user: { id: "a" }, status: "online" })
    const list = () => (cache.guilds.get("g") as unknown as { presences: unknown[] }).presences
    expect(list()).toHaveLength(1)
    cache.update("GUILD_MEMBER_REMOVE", { guild_id: "g", user: { id: "a" } })
    expect(cache.presence("g", "a")).toBeUndefined()
    expect(list()).toHaveLength(0)
  })

  test("a guild that is removed and joined again is a new guild, not one coming back", async () => {
    const { Cache } = await import("@/discord/cache")
    const cache = new Cache()
    cache.derive("READY", { guilds: [{ id: "g" }] })
    cache.derive("GUILD_DELETE", { id: "g", unavailable: true })
    // left while still unavailable: both the outage and the startup load are forgotten
    cache.derive("GUILD_DELETE", { id: "g" })
    expect(cache.derive("GUILD_CREATE", guild("g")).suppress).toBe(false)
    // a guild that loads after an outage during startup counts once, as available again
    cache.derive("READY", { guilds: [{ id: "h" }] })
    cache.derive("GUILD_DELETE", { id: "h", unavailable: true })
    expect(cache.derive("GUILD_CREATE", guild("h")).derived.map((x) => x[0])).toEqual(["guildAvailable"])
    expect(cache.derive("GUILD_CREATE", guild("h")).suppress).toBe(false)
  })

  test("one bot's messages never answer another bot's $awaitMessage", async () => {
    const { notify } = await import("@/discord/interactions")
    const a = await start([{ name: "ask", code: "<$awaitMessage[200;m;true;300ms]>" }])
    const b = await start([])
    a.discord.message("!ask")
    await sleep(30)
    notify(b.client, "MESSAGE_CREATE", { id: "9", channel_id: "200" })
    await waitFor(() => a.discord.posts.length === 1, 2000)
    expect(a.discord.posts[0]?.body.content).toBe("<>")
  })

  test("destroy ends pending waits at once", async () => {
    const { waitEvent } = await import("@/discord/interactions")
    const { client } = await start([])
    const started = Date.now()
    const pending = waitEvent(client, "MESSAGE_CREATE", () => true, 60_000)
    client.destroy()
    expect(await pending).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test("a wait longer than a timer can hold does not end at once", async () => {
    const { waitEvent, notify } = await import("@/discord/interactions")
    const { client } = await start([])
    let ended = false
    const pending = waitEvent(client, "X", () => true, 2 ** 40).then((v) => {
      ended = true
      return v
    })
    await sleep(20)
    expect(ended).toBe(false)
    notify(client, "X", { ok: 1 })
    expect(await pending).toEqual({ ok: 1 })
  })

  test("paths with control characters or encoded slashes are refused", async () => {
    const { client } = await start([])
    for (const path of ["/channels/1/\t../x", "/channels/1%2f..%2fguilds", "/channels/1%5cx"])
      await expect(client.rest.request("GET", path)).rejects.toThrow()
  })
})
