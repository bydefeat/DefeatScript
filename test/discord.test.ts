import { afterEach, describe, expect, test } from "bun:test"
import { arg, defineFunction } from "@/core"
import { type ClientOptions, type Command, DefeatClient } from "@/discord"
import { routeKey } from "@/discord/rest"
import { fakeDiscord, waitFor } from "@/test/fake-discord"

let cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup) fn()
  cleanup = []
})

const start = async (commands: Command[] | string, options: Partial<ClientOptions> = {}) => {
  const discord = fakeDiscord()
  const errors: unknown[] = []
  const client = new DefeatClient({
    token: "test-token",
    prefixes: ["!"],
    commands,
    api: discord.api,
    reconnectDelay: 10,
    onError: (e) => errors.push(e),
    ...options,
  })
  cleanup.push(
    () => client.destroy(),
    () => discord.stop(),
  )
  await client.login()
  return { discord, client, errors }
}

describe("gateway", () => {
  test("identifies with token and intents and resolves on READY", async () => {
    const { discord, client } = await start([{ name: "ping", code: "pong" }])
    expect(client.user?.username).toBe("defeat")
    expect(discord.queries[0]).toBe("?v=10&encoding=json")
    const identify = discord.received.find((p) => p.op === 2)?.d as { token: string; intents: number }
    expect(identify.token).toBe("test-token")
    expect(identify.intents).toBe(1 | (1 << 7) | (1 << 9) | (1 << 12) | (1 << 15))
  })

  test("heartbeats and measures ping", async () => {
    const { client } = await start([])
    await waitFor(() => client.ping >= 0, 200)
  })

  test("resumes the session when asked to reconnect", async () => {
    const { discord } = await start([])
    discord.raw({ op: 7, d: null })
    await waitFor(() => discord.received.some((p) => p.op === 6))
    const resume = discord.received.find((p) => p.op === 6)?.d as { session_id: string; seq: number }
    expect(resume.session_id).toBe("session-1")
    expect(resume.seq).toBe(1)
    expect(discord.sockets.length).toBe(2)
  })

  test("reconnects after the connection drops", async () => {
    const { discord } = await start([])
    discord.sockets[0]?.close(4000)
    await waitFor(() => discord.received.some((p) => p.op === 6))
  })

  test("fatal close code rejects login", async () => {
    const discord = fakeDiscord()
    cleanup.push(() => discord.stop())
    const client = new DefeatClient({ token: "bad", api: discord.api })
    cleanup.push(() => client.destroy())
    await expect(client.login()).rejects.toThrow("Gateway closed with code 4004")
  })
})

describe("commands", () => {
  test("prefix command replies in the channel", async () => {
    const { discord } = await start([{ name: "ping", code: "Pong, $username!" }])
    discord.message("!ping")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.channel).toBe("200")
    expect(discord.posts[0]?.body.content).toBe("Pong, vani!")
    expect(discord.posts[0]?.body.allowed_mentions).toEqual({ parse: ["users"], replied_user: false })
  })

  test("aliases, case and arguments", async () => {
    const { discord } = await start([{ name: "say", aliases: ["echo"], code: "$message|$message[1]|$argCount" }])
    discord.message("!ECHO a b c")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("a b c|b|3")
  })

  test("messages without the prefix or with another name are ignored", async () => {
    const { discord } = await start([{ name: "ping", code: "pong" }])
    discord.message("ping")
    discord.message("!pong")
    discord.message("!ping")
    await waitFor(() => discord.posts.length === 1)
    await new Promise((r) => setTimeout(r, 30))
    expect(discord.posts.length).toBe(1)
  })

  test("commands without a name run on every message", async () => {
    const { discord } = await start([{ code: "$if[$messageContent == hi;hello]" }])
    discord.message("hi")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("hello")
  })

  test("ignores bots and itself unless allowed", async () => {
    const { discord } = await start([
      { name: "a", code: "a" },
      { name: "b", code: "b", allowBots: true },
    ])
    discord.message("!a", { id: "9", username: "other", bot: true })
    discord.message("!b", { id: "1", username: "defeat", bot: true })
    discord.message("!b", { id: "9", username: "other", bot: true })
    await waitFor(() => discord.posts.length === 1)
    await new Promise((r) => setTimeout(r, 30))
    expect(discord.posts.map((p) => p.body.content)).toEqual(["b"])
  })

  test("embed and reply", async () => {
    const { discord } = await start([
      {
        name: "info",
        code: "$title[Hi]$description[Text]$color[#5865F2]$addField[A;1;true]$footer[foot]$reply",
      },
    ])
    discord.message("!info")
    await waitFor(() => discord.posts.length === 1)
    const body = discord.posts[0]?.body
    expect(body?.content).toBe("")
    expect(body?.embeds?.[0]).toEqual({
      title: "Hi",
      description: "Text",
      color: 0x5865f2,
      fields: [{ name: "A", value: "1", inline: true }],
      footer: { text: "foot" },
    })
    expect(body?.message_reference).toEqual({ message_id: "100", fail_if_not_exists: false })
  })

  test("$send posts right away, before the final output", async () => {
    const { discord } = await start([{ name: "two", code: "$!send[first]second" }])
    discord.message("!two")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["first", "second"])
  })

  test("$stop and empty output send nothing", async () => {
    const { discord } = await start([
      { name: "a", code: "x$stop" },
      { name: "b", code: "   " },
      { name: "c", code: "done" },
    ])
    discord.message("!a")
    discord.message("!b")
    discord.message("!c")
    await waitFor(() => discord.posts.length === 1)
    await new Promise((r) => setTimeout(r, 30))
    expect(discord.posts.map((p) => p.body.content)).toEqual(["done"])
  })

  test("runtime errors go to onError and the bot keeps running", async () => {
    const { discord, errors } = await start([
      { name: "bad", code: "$color[nope]" },
      { name: "ok", code: "fine" },
    ])
    discord.message("!bad")
    discord.message("!ok")
    await waitFor(() => discord.posts.length === 1 && errors.length === 1)
    expect(String(errors[0])).toContain('Invalid color "nope"')
  })

  test("ready commands run once connected", async () => {
    let ran = 0
    const counter = defineFunction({
      name: "$count",
      run: () => {
        ran++
      },
    })
    await start([{ type: "clientReady", code: "$count" }], { functions: [counter] })
    await waitFor(() => ran === 1)
  })

  test("loads commands from a folder", async () => {
    const { discord } = await start(`${import.meta.dir}/fixtures/commands`)
    discord.message("!hello")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("Hello vani")
  })
})

describe("variables and cooldowns", () => {
  test("global, user and guild variables keep types and are scoped", async () => {
    const { discord } = await start([
      {
        name: "add",
        code: "$setUserVar[coins;$sum[$getUserVar[coins;;0];5]]$setGlobalVar[n;$array[1]]$setGuildVar[g;x]",
      },
      {
        name: "show",
        code: "$getUserVar[coins] $typeof[$getUserVar[coins]] $getGlobalVar[n] $getGuildVar[g] $getUserVar[x;;none]",
      },
      { name: "other", code: "[$getUserVar[coins]] $getUserVar[coins;300]" },
    ])
    discord.message("!add")
    discord.message("!add")
    discord.message("!show")
    discord.message("!other", { id: "301", username: "b" })
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["10 number [1] x none", "[] 10"])
  })

  test("$userCooldown blocks and reports time left", async () => {
    const { discord } = await start([
      { name: "daily", code: "$userCooldown[$authorID;1h;Wait $formatDuration[$round[$get[cooldown];-3]]]claimed" },
    ])
    discord.message("!daily")
    discord.message("!daily")
    discord.message("!daily", { id: "301", username: "b" })
    await waitFor(() => discord.posts.length === 3)
    const contents = discord.posts.map((p) => p.body.content)
    expect(contents.filter((c) => c === "claimed").length).toBe(2)
    expect(contents.some((c) => /^Wait (1h|59m 59s|59m 58s)$/.test(String(c)))).toBe(true)
  })

  test("$cooldown without a message just stops, and can be cleared", async () => {
    const { discord } = await start([
      { name: "a", code: "$cooldown[k;1h]ran" },
      { name: "clear", code: "$deleteCooldown[k]$getCooldownTime[k]" },
    ])
    discord.message("!a")
    discord.message("!a")
    discord.message("!clear")
    discord.message("!a")
    await waitFor(() => discord.posts.length === 3)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["ran", "0", "ran"])
  })
})

describe("entities, cache and events", () => {
  test("$guild and $channel read from the cache filled by GUILD_CREATE", async () => {
    const { discord } = await start([
      { name: "g", code: "$guild.name $guild.memberCount $channel.name $channel.mention $guildCount" },
    ])
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Defeat",
      member_count: 3,
      roles: [],
      channels: [{ id: "200", name: "general", type: 0 }],
    })
    discord.message("!g")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("Defeat 3 general <#200> 1")
  })

  test("$user fetches from REST once and adds computed fields", async () => {
    const { discord } = await start([
      { name: "u", code: "$user[555].username $user[555].mention $user[555].avatarURL" },
    ])
    discord.routes.set("GET /users/555", { id: "555", username: "neo", discriminator: "0", avatar: null })
    discord.message("!u")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe(
      `neo <@555> https://cdn.discordapp.com/embed/avatars/${Number((555n >> 22n) % 6n)}.png`,
    )
    expect(discord.requests.filter((r) => r.path === "/users/555").length).toBe(1)
  })

  test("$member and $role", async () => {
    const { discord } = await start([
      { name: "m", code: "$member.displayName $role[Admin].hexColor $role[Admin].mention" },
    ])
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "D",
      roles: [{ id: "9", name: "Admin", color: 255 }],
      channels: [],
    })
    discord.routes.set("GET /guilds/400/members/300", { nick: "Vee", user: { id: "300", username: "vani" }, roles: [] })
    discord.message("!m")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("Vee #0000ff <@&9>")
  })

  test("other events run with $event and send to $useChannel", async () => {
    const { discord } = await start([
      { type: "guildMemberAdd", code: "$useChannel[777]Welcome $event.user.username to $event.guild_id" },
    ])
    discord.dispatch("GUILD_MEMBER_ADD", { guild_id: "400", user: { id: "5", username: "newbie" }, roles: [] })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]).toEqual(expect.objectContaining({ channel: "777" }))
    expect(discord.posts[0]?.body.content).toBe("Welcome newbie to 400")
    expect(discord.posts[0]?.body.message_reference).toBeUndefined()
  })

  test("event intents are combined from command types", async () => {
    const { discord } = await start([
      { type: "guildMemberAdd", code: "x" },
      { type: "voiceStateUpdate", code: "x" },
    ])
    const identify = discord.received.find((p) => p.op === 2)?.d as { intents: number }
    expect(identify.intents).toBe(1 | 2 | 128)
  })

  test("unknown command type is a config error", () => {
    expect(() => new DefeatClient({ token: "t", commands: [{ type: "nope" as "clientReady", code: "x" }] })).toThrow(
      'unknown command type "nope"',
    )
  })

  test("actions call the right endpoints with audit log reasons", async () => {
    const { discord } = await start([
      { name: "mod", code: "$ban[;9;spam bot;60]$kick[;8]$timeout[;7;10m;cool down]$removeRole[6;5]done" },
    ])
    for (const r of ["PUT /guilds/400/bans/9", "DELETE /guilds/400/members/8", "PATCH /guilds/400/members/7"])
      discord.routes.set(r, null)
    discord.routes.set("DELETE /guilds/400/members/6/roles/5", null)
    discord.message("!mod")
    await waitFor(() => discord.posts.length === 1)
    const calls = discord.requests.filter((r) => r.path.startsWith("/guilds/"))
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "PUT /guilds/400/bans/9",
      "DELETE /guilds/400/members/8",
      "PATCH /guilds/400/members/7",
      "DELETE /guilds/400/members/6/roles/5",
    ])
    expect(calls[0]?.body).toEqual({ delete_message_seconds: 60 })
    expect(calls[0]?.reason).toBe("spam%20bot")
    expect(
      String((calls[2]?.body as { communication_disabled_until?: string } | undefined)?.communication_disabled_until),
    ).toMatch(/^\d{4}-/)
  })

  test("$editMessage, $deleteMessage and $react", async () => {
    const { discord } = await start([
      { name: "e", code: "$editMessage[200;50;new]$react[👍;<:ok:123>]$deleteMessage[200;100]" },
    ])
    discord.routes.set("PATCH /channels/200/messages/50", { id: "50" })
    discord.routes.set("DELETE /channels/200/messages/100", null)
    discord.routes.set(`PUT /channels/200/messages/100/reactions/${encodeURIComponent("👍")}/@me`, null)
    discord.routes.set("PUT /channels/200/messages/100/reactions/ok%3A123/@me", null)
    discord.message("!e")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("true1")
    expect(discord.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "PATCH /channels/200/messages/50",
      `PUT /channels/200/messages/100/reactions/${encodeURIComponent("👍")}/@me`,
      "PUT /channels/200/messages/100/reactions/ok%3A123/@me",
      "DELETE /channels/200/messages/100",
      "POST /channels/200/messages",
    ])
  })
})

describe("compile-time safety", () => {
  const shell = defineFunction({ name: "$shell", tier: "unsafe", args: [arg.string()], run: (_ctx, s) => s })

  test("unsafe functions are rejected unless allowUnsafe", () => {
    expect(
      () => new DefeatClient({ token: "t", functions: [shell], commands: [{ name: "x", code: "$shell[ls]" }] }),
    ).toThrow("x: 1 error(s):\n$shell is unsafe and disabled")
    expect(
      () =>
        new DefeatClient({
          token: "t",
          functions: [shell],
          allowUnsafe: true,
          commands: [{ name: "x", code: "$shell[ls]" }],
        }),
    ).not.toThrow()
  })

  test("compile errors name the command file", () => {
    expect(() => new DefeatClient({ token: "t", commands: [{ path: "cmds/a.ts", code: "$sendd[x]" }] })).toThrow(
      "cmds/a.ts: 1 error(s):\nUnknown function $sendd, did you mean $send?",
    )
  })
})

describe("rest", () => {
  test("route keys keep the major parameter only", () => {
    expect(routeKey("POST", "/channels/123456789012345678/messages/223456789012345678")).toBe(
      "POST /channels/123456789012345678/messages/:id",
    )
  })

  test("retries after a 429", async () => {
    const { discord, client } = await start([])
    await client.rest.request("POST", "/channels/429/messages", { content: "x" })
    expect(discord.posts.length).toBe(1)
  })

  test("API errors carry status and message", async () => {
    const { client } = await start([])
    await expect(client.rest.request("GET", "/nope")).rejects.toThrow("Discord API 404: Unknown route")
  })
})
