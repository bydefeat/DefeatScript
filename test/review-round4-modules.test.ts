import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib } from "@/core"
import { Container } from "@/discord/container"
import component from "@/discord/modules/component"
import interaction from "@/discord/modules/interaction"
import message from "@/discord/modules/message"
import { emojiText } from "@/discord/shared/channel"
import { start, waitFor } from "@/test/harness"

// the fake gateway's messages come from guild 400, channel 200
const sandboxed = (code: string) =>
  start([{ name: "t", code }], { sandbox: true }).then(async (s) => {
    s.discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    await waitFor(() => s.client.cache.guilds.size === 1)
    return s
  })

const interact = (discord: Awaited<ReturnType<typeof start>>["discord"], extra: Record<string, unknown>) =>
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type: 3,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300" } },
    data: { custom_id: "b", component_type: 2 },
    ...extra,
  })

const reg = new Registry(...stdlib, component, interaction, message)
const build = (code: string, data: Record<string, unknown> = {}) => {
  const container = new Container()
  const client = { cache: { guilds: new Map() }, user: { id: "1" }, options: {}, registry: reg }
  const msg = { id: "100", channel_id: "200", content: "", author: { id: "300" } }
  run(compile(code, reg), { data: { client, container, args: [], message: msg, ...data } })
  return container
}

describe("round 4: fetched channels keep their own guild", () => {
  test("a DM channel fetched with $fetchChannels does not become the guild's own", async () => {
    const { discord, client, errors } = await sandboxed("$fetchChannels[;777]$deleteMessage[777;5555]")
    discord.routes.set("GET /channels/777", { id: "777", type: 1 })
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(client.cache.raw.channels.get("777")?.guild_id).toBeUndefined()
    expect(discord.requests.some((r) => r.path.startsWith("/channels/777/messages"))).toBe(false)
  })

  test("a channel listed with another guild's ID is not cached as this guild's", async () => {
    // the refused delete is a failure ($deleteMessage counts 0), not an error
    const { discord, client } = await sandboxed("$fetchChannels$deleteMessage[778;5555]done")
    discord.routes.set("GET /guilds/400/channels", [
      { id: "778", type: 0, guild_id: "401" },
      { id: "779", type: 0 },
    ])
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    expect(client.cache.raw.channels.get("778")?.guild_id).not.toBe("400")
    expect(client.cache.raw.channels.get("779")?.guild_id).toBe("400")
    expect(discord.requests.some((r) => r.path.startsWith("/channels/778/messages"))).toBe(false)
  })
})

describe("round 4: $setAuditLogReason reaches every moderation request", () => {
  test("members, roles, emojis, stickers and messages carry the reason", async () => {
    const code = [
      "$setAuditLogReason[why]",
      "$ban[$guildID;5]$unban[$guildID;5]$kick[$guildID;5]$timeout[$guildID;5;1m]",
      "$voiceKick[$guildID;5]$memberSetNickname[$guildID;5;n]$memberSetRoles[$guildID;5;7]",
      "$memberAddRoles[$guildID;5;7]$memberRemoveRoles[$guildID;5;7]$pruneMembers[$guildID;7]",
      "$deleteRoles[$guildID;8]$editRolePosition[$guildID;8;2]$editRoleName[$guildID;8;x]$addRole[$guildID;r]",
      "$addEmoji[$guildID;e;data:image/png,AA]$editEmoji[$guildID;9;f]$deleteEmojis[$guildID;9]",
      "$editSticker[11;s]$deleteStickers[$guildID;11]",
      "$pinMessage[200;55]$unpinMessage[200;55]$deleteMessage[200;56]$deleteMessage[200;57;58]done",
    ].join("")
    const { discord } = await start([{ name: "a", code }])
    discord.routes.set("GET /guilds/400/members/5", { user: { id: "5" }, roles: [] })
    discord.routes.set("GET /stickers/11", { id: "11", guild_id: "400", format_type: 1 })
    discord.message("!a")
    await waitFor(() => discord.posts.length === 1)
    const writes = discord.requests.filter((r) => r.method !== "GET" && r.path !== "/channels/200/messages")
    expect(writes.length).toBe(23)
    expect(writes.filter((r) => r.reason !== "why").map((r) => `${r.method} ${r.path}`)).toEqual([])
  })
})

describe("round 4: component interactions know their message", () => {
  test("$messageID, $getMessage and $pinMessage work in a button handler", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "b", code: "$let[p;$pinMessage]$messageID|$getMessage[;;content]" },
    ])
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.routes.set("PUT /channels/200/messages/pins/55", null)
    interact(discord, { message: { id: "55", channel_id: "200", content: "hi", author: { id: "1" } } })
    await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
    const body = discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body as {
      data: { content: string }
    }
    expect(body.data.content).toBe("55|hi")
    expect(discord.requests.some((r) => r.method === "PUT" && r.path === "/channels/200/messages/pins/55")).toBe(true)
  })

  test("$messageID in messageDelete is the deleted message", async () => {
    const { discord } = await start([{ type: "messageDelete", code: "$sendMessage[200;gone $messageID]" }])
    discord.dispatch("MESSAGE_DELETE", { id: "66", channel_id: "200", guild_id: "400" })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("gone 66")
  })
})

describe("round 4: guild and channel of events", () => {
  test("$guildID in guildCreate is the guild itself", async () => {
    const { discord } = await start([{ type: "guildCreate", code: "$sendMessage[200;g=$guildID]" }])
    discord.dispatch("GUILD_CREATE", { id: "400", name: "Home", roles: [], members: [], channels: [] })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("g=400")
  })

  test("$guildID is empty in a DM", async () => {
    const { discord, errors } = await start([{ name: "g", code: "[$guildID]" }])
    discord.dispatch("MESSAGE_CREATE", { id: "100", channel_id: "250", content: "!g", author: { id: "300" } })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("[]")
    expect(errors).toEqual([])
  })

  test("$channelID in channelCreate and threadCreate is the new channel", async () => {
    const { discord } = await start([
      { type: "channelCreate", code: "$sendMessage[200;c=$channelID]" },
      { type: "threadCreate", code: "$sendMessage[200;t=$channelID]" },
    ])
    discord.dispatch("CHANNEL_CREATE", { id: "901", type: 0, guild_id: "400" })
    discord.dispatch("THREAD_CREATE", { id: "902", type: 11, guild_id: "400", parent_id: "200" })
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts.map((p) => p.body.content).sort()).toEqual(["c=901", "t=902"])
  })
})

describe("round 4: Components V2 keep their flag", () => {
  const v2 = { id: "55", channel_id: "200", flags: 32768, components: [{ type: 10, content: "hi" }] }

  test("$fetchComponents and $fetchResponse copy the V2 flag", async () => {
    const { discord } = await start([
      { name: "c", code: "$fetchComponents[200;55]" },
      { name: "r", code: "$fetchResponse[200;55]" },
    ])
    discord.routes.set("GET /channels/200/messages/55", { ...v2, attachments: [], embeds: [] })
    discord.message("!c")
    discord.message("!r")
    await waitFor(() => discord.posts.length === 2)
    for (const p of discord.posts) {
      expect(p.body.flags).toBe(32768)
      expect(p.body.components).toEqual(v2.components)
    }
  })

  test("$addActionRowTo on a V2 message sends the V2 flag", async () => {
    const { discord } = await start([
      { name: "a", code: "$addActionRowTo[200;55;$addActionRow$addButton[a;A;Primary];true]" },
    ])
    discord.routes.set("GET /channels/200/messages/55", { ...v2, flags: 32768 | 4 })
    discord.routes.set("PATCH /channels/200/messages/55", {})
    discord.message("!a")
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    expect(discord.requests.find((r) => r.method === "PATCH")?.body).toMatchObject({ flags: 32768 | 4 })
  })
})

describe("round 4: interaction answers", () => {
  test("$interactionFollowUp as the first answer is the reply itself", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "b", code: "$interactionFollowUp[hi]" }])
    discord.routes.set("POST /interactions/9/tok/callback", null)
    interact(discord, {})
    await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
    await new Promise((r) => setTimeout(r, 30))
    expect(discord.requests.some((r) => r.path.startsWith("/webhooks/"))).toBe(false)
    expect(discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body).toMatchObject({
      type: 4,
      data: { content: "hi" },
    })
  })

  test("$interactionUpdate in a slash command replies", async () => {
    const { discord } = await start([{ type: "interactionCreate", code: "$interactionUpdate[hi]" }])
    discord.routes.set("POST /interactions/9/tok/callback", null)
    interact(discord, { type: 2, data: { id: "5", name: "x", type: 1 } })
    await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
    expect(discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body).toMatchObject({ type: 4 })
  })

  test("an edit of the deferred reply drops the ephemeral and silent flags", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "b", code: "$ephemeral$defer$silent$interactionReply[x]" },
    ])
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.routes.set("PATCH /webhooks/1/tok/messages/@original", {})
    interact(discord, {})
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    const body = discord.requests.find((r) => r.method === "PATCH")?.body as { flags?: number; content: string }
    expect(body.content).toBe("x")
    expect(body.flags).toBeUndefined()
  })
})

describe("round 4: limits", () => {
  const long = (n: number) => "x".repeat(n)

  test("select option texts are at most 100 characters", () => {
    const c = build(`$addActionRow$addStringSelectMenu[s;P]$addOption[${long(101)};;v]`)
    expect(() => c.payload()).toThrow("option 1 label is 101 long, the limit is 100")
  })

  test("a select menu needs a row of its own, and a row may not be empty", () => {
    const mixed = build("$addActionRow$addButton[a;A;Primary]$addStringSelectMenu[s;P]$addOption[o;;v]")
    expect(() => mixed.payload()).toThrow("mixes a select menu")
    const empty = build("$addActionRow")
    empty.content = "x"
    expect(() => empty.payload()).toThrow("empty action row")
  })

  test("Components V2 text is at most 4000 characters together", () => {
    const c = build(`$addTextDisplay[${long(3000)}]$addTextDisplay[${long(1001)}]`)
    expect(() => c.payload()).toThrow("the text of all text displays together is 4001 long")
  })

  test("modal titles and labels are at most 45, choices at most 25", () => {
    const i = { interaction: { id: "9", type: 3, token: "t", application_id: "1" } }
    expect(() => build(`$modal[f;${long(46)}]`, i)).toThrow("$modal: the title is 46 long, the limit is 45")
    expect(() => build(`$modal[f;T]$addTextInput[a;${long(46)}]`, i)).toThrow("$addTextInput: the label")
    expect(() => build(`$modal[f;T]$addLabel[${long(46)};;]`, i)).toThrow("$addLabel: the label")
    expect(() => build("$addChoice[a;a]".repeat(26), i)).toThrow("$addChoice")
    expect(() => build("$addChoice[a;a]".repeat(25), i)).not.toThrow()
  })

  test("rows added with $addButtonTo are checked like a new message", async () => {
    const { discord, errors } = await start([{ name: "a", code: `$addButtonTo[200;55;a;${long(81)};Primary]` }])
    discord.routes.set("GET /channels/200/messages/55", { id: "55", channel_id: "200", components: [] })
    discord.routes.set("PATCH /channels/200/messages/55", {})
    discord.message("!a")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("$addButtonTo: component 1.1 label is 81 long")
    expect(discord.requests.some((r) => r.method === "PATCH")).toBe(false)
  })
})

describe("round 4: smaller fixes", () => {
  test("$loadEmbeds refuses an item that is not an object", () => {
    expect(() => build("$loadEmbeds[null]")).toThrow("$loadEmbeds: embed 1 is not an object")
    expect(() => build('$loadEmbeds[[{"title":"a"},5]]')).toThrow("embed 2 is not an object")
    expect(build('$loadEmbeds[{"title":"a"}]').embeds).toEqual([{ title: "a" }])
  })

  test("$editOption changes the label only when one is given", () => {
    const c = build("$addActionRow$addStringSelectMenu[s;P]$addOption[A;;a]$editOption[A;;;b]")
    const menu = (c.components[0] as { components: { options: { label: string; value: string }[] }[] }).components[0]
    expect(menu?.options[0]).toMatchObject({ label: "A", value: "b" })
  })

  test("$sendMessage to another channel drops the $reply reference", async () => {
    const { discord } = await start([{ name: "r", code: "$reply[200;55]$sendMessage[201;x]$reply[200;55]y" }])
    discord.message("!r")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts[0]?.body.message_reference).toBeUndefined()
    expect(discord.posts[1]?.body.message_reference).toMatchObject({ message_id: "55" })
  })

  test("$transcript stops on a page that does not move", async () => {
    const { discord } = await start([{ name: "t", code: "$transcript[200;m;$get[m];,]" }])
    const page = Array.from({ length: 100 }, (_, i) => ({ id: String(1000 - i), content: "" }))
    discord.routes.set("GET /channels/200/messages", page)
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1, 3000)
    expect(String(discord.posts[0]?.body.content).split(",").length).toBe(100)
  })

  test("$transcript reads at most 100 000 messages", async () => {
    const { discord, client } = await start([{ name: "t", code: "$let[x;$transcript[200;m;;,]]done" }])
    const rest = client.rest
    const original = rest.request.bind(rest)
    let calls = 0
    rest.request = ((method: string, path: string, ...more: unknown[]) => {
      const m = /^\/channels\/200\/messages\?limit=100(?:&before=(\d+))?$/.exec(path)
      if (method !== "GET" || !m) return (original as (...a: unknown[]) => unknown)(method, path, ...more)
      calls++
      const top = m[1] ? Number(m[1]) - 1 : 10_000_000
      return Promise.resolve(Array.from({ length: 100 }, (_, i) => ({ id: String(top - i) })))
    }) as typeof rest.request
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1, 10_000)
    expect(calls).toBe(1000)
  }, 15_000)

  test("emoji text keeps the a of animated emojis", () => {
    expect(emojiText("1", "wave", true)).toBe("<a:wave:1>")
    expect(emojiText("1", "wave")).toBe("<:wave:1>")
  })

  test("$roleColor of a role without color is #000000, like the role's color property", async () => {
    const { discord, client } = await start([{ name: "c", code: "$roleColor[400;8]|$roleColor[400;8;Secondary]" }])
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [{ id: "8", name: "r", color: 0, permissions: "0", position: 1 }],
      members: [],
      channels: [],
    })
    await waitFor(() => client.cache.guilds.size === 1)
    discord.message("!c")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("#000000|")
  })
})
