import { describe, expect, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

const guild = {
  id: "400",
  name: "Defeat",
  owner_id: "1",
  roles: [
    { id: "400", name: "@everyone", permissions: String((1 << 10) | (1 << 11)) },
    { id: "500", name: "Mod", permissions: "0" },
  ],
  channels: [
    { id: "200", name: "general", type: 0, position: 3 },
    {
      id: "201",
      name: "locked",
      type: 0,
      parent_id: "202",
      permission_overwrites: [
        { id: "400", type: 0, allow: "0", deny: String(1 << 11) },
        { id: "500", type: 0, allow: String(1 << 11), deny: "0" },
      ],
    },
    { id: "202", name: "cat", type: 4 },
  ],
}

const boot = async (code: string) => {
  const ctx = await start([{ name: "t", code }])
  ctx.discord.dispatch("GUILD_CREATE", guild)
  ctx.discord.routes.set("GET /guilds/400/members/300", { user: { id: "300" }, roles: ["500"] })
  ctx.discord.routes.set("GET /guilds/400/members/301", { user: { id: "301" }, roles: [] })
  return ctx
}

describe("channel", () => {
  test("getters read the cache and fall back to the current channel", async () => {
    const { discord } = await boot(
      "$channelName $channelType[202] $channelPosition $channelCategoryID[201] $channelChildrenIDs[202] $channelID[locked]",
    )
    expect((await reply(discord, "!t"))?.content).toBe('general GuildCategory 3 202 ["201"] 201')
  })

  test("permissions apply everyone, role and member overwrites", async () => {
    const { discord } = await boot(
      "$channelHasPerms[201;300;SendMessages] $channelHasPerms[201;301;SendMessages] $channelHasAnyPerms[201;400;ViewChannel;SendMessages] $channelPermissionsFor[201;301;,]",
    )
    expect((await reply(discord, "!t"))?.content).toBe("true false true ViewChannel")
  })

  test("$modifyChannelPerms merges into the existing overwrite", async () => {
    const { discord } = await boot("$modifyChannelPerms[201;500;-SendMessages;+ViewChannel]")
    discord.routes.set("PUT /channels/201/permissions/500", null)
    discord.message("!t")
    await waitFor(() => discord.requests.some((r) => r.method === "PUT"))
    expect(discord.requests.find((r) => r.method === "PUT")?.body).toEqual({
      allow: String(1 << 10),
      deny: String(1 << 11),
      type: 0,
    })
  })

  test("$sendMessage sends the container to another channel and resets it", async () => {
    const { discord } = await boot("$sendMessage[201;hello;true]")
    await reply(discord, "!t", 2)
    expect(discord.posts[0]).toEqual({ channel: "201", body: expect.objectContaining({ content: "hello" }) })
    expect(discord.posts[1]?.body.content).toBe("m1")
  })

  test("$transcript runs code per message, oldest first", async () => {
    const { discord } = await boot("$transcript[200;m;<$get[m]>;,]")
    discord.routes.set("GET /channels/200/messages", [{ id: "12" }, { id: "11" }])
    expect((await reply(discord, "!t"))?.content).toBe("<11>,<12>")
  })
})

describe("poll", () => {
  test("$poll and answers build the message poll", async () => {
    const { discord } = await boot("$poll[Best?;2h;true]$pollAnswer[A;👍]$pollAnswers[B;;C;<:x:123456789012345678>]")
    expect((await reply(discord, "!t"))?.poll).toEqual({
      question: { text: "Best?" },
      duration: 2,
      allow_multiselect: true,
      answers: [
        { poll_media: { text: "A", emoji: { name: "👍" } } },
        { poll_media: { text: "B" } },
        { poll_media: { text: "C", emoji: { id: "123456789012345678" } } },
      ],
    })
  })
})

describe("webhook", () => {
  test("$webhookSend posts to the webhook route with overrides", async () => {
    const { discord } = await boot("$webhookSend[https://discord.com/api/webhooks/77/tok;hi;true;bot]")
    discord.routes.set("POST /webhooks/77/tok", { id: "900" })
    expect((await reply(discord, "!t"))?.content).toBe("900")
    expect(discord.requests.find((r) => r.path === "/webhooks/77/tok")?.body).toMatchObject({
      content: "hi",
      username: "bot",
    })
  })
})

describe("soundboard", () => {
  test("sound getters fetch the sound", async () => {
    const { discord } = await boot("$soundName[400;600] $soundVolume[400;600] $soundEmoji[400;600]")
    discord.routes.set("GET /guilds/400/soundboard-sounds/600", {
      sound_id: "600",
      name: "boom",
      volume: 0.5,
      emoji_id: null,
      emoji_name: "💥",
      available: true,
    })
    expect((await reply(discord, "!t"))?.content).toBe("boom 0.5 💥")
  })
})
