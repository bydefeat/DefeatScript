import { describe, expect, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

const msg = (extra: Record<string, unknown>) => ({
  id: "100",
  channel_id: "200",
  guild_id: "400",
  author: { id: "300", username: "vani" },
  mentions: [],
  mention_roles: [],
  ...extra,
})

describe("embeds", () => {
  test("index, hyperlink, field edits and bare $timestamp", async () => {
    const { discord } = await start([
      {
        name: "e",
        code: "$title[Hi;https://x.dev]$addField[a;1]$addField[b;2;true]$editField[0;A;;true]$deleteField[1]$description[two;1]$timestamp",
      },
    ])
    const body = await reply(discord, "!e")
    expect(body?.embeds?.[0]).toMatchObject({
      title: "Hi",
      url: "https://x.dev",
      fields: [{ name: "A", value: "1", inline: true }],
    })
    expect(typeof body?.embeds?.[0]?.timestamp).toBe("string")
    expect(body?.embeds?.[1]).toEqual({ description: "two" })
  })

  test("$loadEmbeds and $loadComponents wrap loose components in a row", async () => {
    const { discord } = await start([
      {
        name: "l",
        code: '$loadEmbeds[{"title":"x"}]$loadComponents[[{"type":2,"label":"b","custom_id":"c","style":1}]]',
      },
    ])
    const body = await reply(discord, "!l")
    expect(body?.embeds).toEqual([{ title: "x" }])
    expect(body?.components).toEqual([{ type: 1, components: [{ type: 2, label: "b", custom_id: "c", style: 1 }] }])
  })
})

describe("response flags", () => {
  test("$reply pings by default, $silent, $tts and $sticker", async () => {
    const { discord } = await start([
      { name: "a", code: "x$reply" },
      { name: "b", code: "y$reply[;;true]$silent$tts$sticker[9]" },
    ])
    const a = await reply(discord, "!a")
    expect(a?.message_reference).toEqual({ message_id: "100", fail_if_not_exists: false })
    expect(a?.allowed_mentions).toEqual({ parse: ["users"], replied_user: true })
    const b = await reply(discord, "!b")
    expect(b).toMatchObject({ flags: 4096, tts: true, sticker_ids: ["9"], allowed_mentions: { replied_user: false } })
  })
})

describe("message getters", () => {
  test("default to the current message, fetch others by ID", async () => {
    const { discord } = await start([
      {
        name: "g",
        code: "$messageContent|$messageContent[200;55]|$getMessage[200;55;authorID]|$messageType[200;55]|$messageAttachments[200;55;,]|$hasEmbeds",
      },
    ])
    discord.routes.set(
      "GET /channels/200/messages/55",
      msg({
        id: "55",
        content: "old",
        type: 19,
        author: { id: "7" },
        embeds: [],
        attachments: [{ url: "u1" }, { url: "u2" }],
      }),
    )
    expect((await reply(discord, "!g"))?.content).toBe("!g|old|7|Reply|u1,u2|false")
  })

  test("actions return booleans and counts", async () => {
    const { discord } = await start([
      { name: "p", code: "$pinMessage|$addMessageReactions[200;100;👍;x]|$deleteMessage[200;1;2]" },
    ])
    discord.routes.set("PUT /channels/200/messages/pins/100", null)
    discord.routes.set(`PUT /channels/200/messages/100/reactions/${encodeURIComponent("👍")}/@me`, null)
    discord.routes.set("POST /channels/200/messages/bulk-delete", null)
    expect((await reply(discord, "!p"))?.content).toBe("true|1|2")
  })
})

describe("mentions", () => {
  test("read mentions and control allowed_mentions", async () => {
    const { discord } = await start([
      {
        name: "m",
        code: "$mentioned[0]|$mentioned[3;true]|$mentionedUserCount|$mentionedChannels[0]|$isRoleMentioned[200;100;<@&8>]$disableAllMentions$enableUserMentions[1;2]",
      },
    ])
    discord.dispatch(
      "MESSAGE_CREATE",
      msg({ content: "!m <#77>", mentions: [{ id: "5", username: "a" }], mention_roles: ["8"] }),
    )
    await waitFor(() => discord.posts.length === 1)
    const body = discord.posts[0]?.body
    expect(body?.content).toBe("5|300|1|77|true")
    expect(body?.allowed_mentions).toEqual({ parse: [], users: ["1", "2"], replied_user: false })
  })
})

describe("emojis, stickers and reactions", () => {
  test("emoji and sticker getters read the guild cache", async () => {
    const { discord } = await start([
      {
        name: "x",
        code: "$emoji[123456789012345678]|$emojiURL[<a:ok:123456789012345678>]|$emojiIdentifier[123456789012345678]|$emojiID[ok]|$emojiCount[animated]|$stickerName[223456789012345678]|$stickerFormat[223456789012345678]",
      },
    ])
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "g",
      roles: [],
      channels: [],
      emojis: [{ id: "123456789012345678", name: "ok", animated: true }],
      stickers: [{ id: "223456789012345678", name: "wave", format_type: 1 }],
    })
    await new Promise((r) => setTimeout(r, 20))
    expect((await reply(discord, "!x"))?.content).toBe(
      "<a:ok:123456789012345678>|https://cdn.discordapp.com/emojis/123456789012345678.gif|a:ok:123456789012345678|123456789012345678|1|wave|PNG",
    )
  })

  test("reaction events expose the emoji, author and count", async () => {
    const { discord } = await start([
      {
        type: "messageReactionAdd",
        code: "$useChannel[200]$reactionEmoji|$reactionAuthorID|$reactionMessageID|$reactionCount|$messageContent",
      },
    ])
    discord.routes.set(
      "GET /channels/200/messages/100",
      msg({ content: "hey", reactions: [{ emoji: { id: null, name: "👍" }, count: 3 }] }),
    )
    discord.dispatch("MESSAGE_REACTION_ADD", {
      user_id: "300",
      message_id: "100",
      channel_id: "200",
      emoji: { id: null, name: "👍" },
    })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("👍|300|100|3|hey")
  })
})

describe("search", () => {
  const found = (ids: string[], total = ids.length) => ({
    total_results: total,
    doing_deep_historical_index: false,
    messages: ids.map((id) => [msg({ id, content: `hit ${id}` })]),
  })

  test("$searchMessages returns IDs or a property and passes filters to Discord", async () => {
    const { discord } = await start([
      { name: "s", code: "$searchMessages[;hello world;;, ;author_id=300;has=image;has=-link;limit=2]" },
      { name: "c", code: "$searchMessages[400;hi;content;|]" },
      { name: "n", code: "$searchMessagesCount[;;channel_id=200]" },
    ])
    const seen: URLSearchParams[] = []
    discord.routes.set("GET /guilds/400/messages/search", (url: URL) => {
      seen.push(url.searchParams)
      return found(["1", "2"], 42)
    })
    expect((await reply(discord, "!s"))?.content).toBe("1, 2")
    expect([...(seen[0] as URLSearchParams)]).toEqual([
      ["content", "hello world"],
      ["author_id", "300"],
      ["has", "image"],
      ["has", "-link"],
      ["limit", "2"],
    ])
    expect((await reply(discord, "!c"))?.content).toBe("hit 1|hit 2")
    expect((await reply(discord, "!n"))?.content).toBe("42")
    expect([...(seen[2] as URLSearchParams)]).toEqual([["channel_id", "200"]])
  })

  test("$searchMessages waits for Discord's index and gives up after a few tries", async () => {
    const { discord, errors } = await start([{ name: "s", code: "$searchMessages[;a;;,]" }])
    let calls = 0
    const indexing = () =>
      Response.json(
        { message: "Index not yet available. Try again later", code: 110000, documents_indexed: 0, retry_after: 0.01 },
        { status: 202 },
      )
    discord.routes.set("GET /guilds/400/messages/search", () => (++calls === 2 ? found(["7"]) : indexing()))
    expect((await reply(discord, "!s"))?.content).toBe("7")
    expect(calls).toBe(2)
    discord.message("!s")
    await waitFor(() => errors.length === 1)
    expect(calls).toBe(5)
    expect(String(errors[0])).toContain("still indexing")
  })

  test("$searchMessages refuses an unknown filter", async () => {
    const { discord, errors } = await start([{ name: "s", code: "$searchMessages[;a;;;author=1]" }])
    discord.message("!s")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("expected filter=value with one of author_id")
    expect(discord.requests.some((r) => r.path.includes("/search"))).toBe(false)
  })
})
