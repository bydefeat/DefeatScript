import { describe, expect, test } from "bun:test"
import { Resources } from "@/core"
import { start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Fake = Awaited<ReturnType<typeof start>>["discord"]

let ids = 0
const click = (discord: Fake, message: string, custom: string, user = "300") => {
  const id = `i${++ids}`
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

const say = (discord: Fake, content: string, author = "300", channel = "200") =>
  discord.dispatch("MESSAGE_CREATE", {
    id: `x${++ids}`,
    channel_id: channel,
    guild_id: "400",
    content,
    author: { id: author, username: "u" },
  })

const callbacks = (discord: Fake) =>
  discord.requests
    .filter((r) => r.path.startsWith("/interactions/"))
    .map((r) => ({ path: r.path, body: r.body as { type: number; data?: Record<string, unknown> } }))

describe("message collector", () => {
  test("runs for each matching message until max, then its end code with the count and reason", async () => {
    const { discord } = await start([
      {
        name: "col",
        code: "$let[id;$createMessageCollector[200;$checkContains[$message;go]==true;got $message;5s;2;done $collectedCount $collectorEndReason]]started",
      },
    ])
    discord.message("!col")
    await waitFor(() => discord.posts.some((p) => p.body.content === "started"))
    say(discord, "nothing here")
    say(discord, "go one")
    say(discord, "go two")
    say(discord, "go three")
    await waitFor(() => discord.posts.some((p) => String(p.body.content).startsWith("done")))
    await sleep(30)
    expect(discord.posts.map((p) => p.body.content).filter((c) => c !== "started")).toEqual([
      "got go one",
      "got go two",
      "done 2 limit",
    ])
  })

  test("ignores its own messages, sees the variables where it was made, and ends on time", async () => {
    const { discord } = await start([
      {
        name: "col",
        code: "$let[n;0]$let[id;$createMessageCollector[200;;$let[n;$sum[$get[n];1]]echo $get[n];150ms;;over $get[n] $collectorEndReason]]",
      },
    ])
    discord.message("!col")
    await sleep(30)
    say(discord, "a")
    await waitFor(() => discord.posts.some((p) => p.body.content === "echo 1"))
    // the bot's own "echo 1" comes back through the gateway: it is not collected
    say(discord, "echo 1", "1")
    say(discord, "b")
    await waitFor(() => discord.posts.some((p) => String(p.body.content).startsWith("over")))
    expect(discord.posts.map((p) => p.body.content)).toEqual(["echo 1", "echo 2", "over 2 time"])
  })

  test("$stopCollector ends it at once with reason stopped; destroy ends it silently", async () => {
    const { discord, client } = await start([
      {
        name: "col",
        code: "$setGlobalVar[c;$createMessageCollector[200;;seen;5s;;end $collectorEndReason]]",
      },
      { name: "stop", code: "$stopCollector[$getGlobalVar[c]]" },
      { name: "col2", code: "$let[id;$createMessageCollector[201;;seen2;5s;;end2]]" },
    ])
    discord.message("!col")
    await sleep(30)
    discord.message("!stop")
    await waitFor(() => discord.posts.some((p) => p.body.content === "end stopped"))
    discord.message("!col2")
    await sleep(30)
    client.destroy()
    await sleep(30)
    expect(discord.posts.map((p) => p.body.content).filter((c) => c === "end2")).toEqual([])
  })
})

describe("component collector", () => {
  test("answers each matching click and acknowledges the ones its code does not answer", async () => {
    const { discord } = await start([
      {
        type: "interactionCreate",
        name: "never",
        code: "",
      },
      {
        name: "col",
        code: "$let[id;$createComponentCollector[55;$customID!=skip;$if[$customID==reply;$interactionReply[hi $collectedCount]];5s;3]]",
      },
    ])
    discord.message("!col")
    await sleep(30)
    click(discord, "55", "reply")
    click(discord, "55", "skip")
    click(discord, "56", "reply")
    click(discord, "55", "quiet")
    await waitFor(() => callbacks(discord).length >= 2)
    await sleep(30)
    const first = callbacks(discord)[0]?.path.split("/")[2] as string
    const types = callbacks(discord).map((c) => [
      Number(c.path.split("/")[2]?.slice(1)) - Number(first.slice(1)),
      c.body.type,
      c.body.data?.content,
    ])
    // the first click is answered by its code, the fourth (no reply in its code) acknowledged
    expect(types).toEqual([
      [0, 4, "hi 1"],
      [3, 6, undefined],
    ])
  })
})

describe("$paginate", () => {
  test("sends the first page with buttons and turns pages for the user who ran it", async () => {
    const { discord } = await start([{ name: "book", code: "$paginate[5s;$title[One]first;second;third]" }])
    discord.message("!book")
    await waitFor(() => discord.posts.length === 1)
    const firstPost = discord.posts[0]?.body as {
      content: string
      embeds: { title?: string }[]
      components: { components: { custom_id: string; label: string; disabled: boolean }[] }[]
    }
    expect(firstPost.content).toBe("first")
    expect(firstPost.embeds[0]?.title).toBe("One")
    const row = firstPost.components[0]?.components ?? []
    expect(row.map((b) => [b.label, b.disabled])).toEqual([
      ["⏮", true],
      ["◀", true],
      ["1/3", true],
      ["▶", false],
      ["⏭", false],
    ])
    const next = row[3]?.custom_id as string
    const lastId = row[4]?.custom_id as string

    click(discord, "m1", next)
    await waitFor(() => callbacks(discord).length === 1)
    const update = callbacks(discord)[0]?.body
    expect(update?.type).toBe(7)
    expect(update?.data?.content).toBe("second")
    expect(update?.data?.embeds).toEqual([])

    click(discord, "m1", lastId, "999")
    await waitFor(() => callbacks(discord).length === 2)
    expect(callbacks(discord)[1]?.body).toMatchObject({ type: 4, data: { flags: 64 } })

    click(discord, "m1", lastId)
    await waitFor(() => callbacks(discord).length === 3)
    const lastPage = callbacks(discord)[2]?.body.data as {
      content: string
      components: { components: { label: string; disabled: boolean }[] }[]
    }
    expect(lastPage.content).toBe("third")
    expect(lastPage.components[0]?.components.map((b) => [b.label, b.disabled])).toEqual([
      ["⏮", false],
      ["◀", false],
      ["3/3", true],
      ["▶", true],
      ["⏭", true],
    ])
  })

  test("greys its buttons when the time is up", async () => {
    const { discord } = await start([{ name: "book", code: "$paginate[100ms;a;b]" }])
    discord.routes.set("PATCH /channels/200/messages/m1", { id: "m1" })
    discord.message("!book")
    await waitFor(() => discord.posts.length === 1)
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    const patch = discord.requests.find((r) => r.method === "PATCH")?.body as {
      components: { components: { disabled: boolean }[] }[]
    }
    expect(patch.components[0]?.components.every((b) => b.disabled)).toBe(true)
  })

  test("one page is sent without buttons", async () => {
    const { discord } = await start([{ name: "book", code: "$paginate[1s;only]" }])
    discord.message("!book")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("only")
    expect(discord.posts[0]?.body.components).toEqual([])
  })

  test("in a slash command it is the reply", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "open", code: "$paginate[1s;p1;p2]" }])
    click(discord, "x", "open")
    await waitFor(() => callbacks(discord).length === 1)
    const reply = callbacks(discord)[0]
    expect(reply?.body).toMatchObject({ type: 4, data: { content: "p1" } })
  })
})

describe("limits", () => {
  test("a collector's time must be a positive duration", async () => {
    const { discord, errors } = await start([{ name: "c", code: "$createMessageCollector[200;;x;0s]" }])
    discord.message("!c")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("positive duration")
  })
})

describe("sandbox", () => {
  test("a collector sees only its own guild's messages and its code runs as that guild", async () => {
    const s = await start(
      [{ name: "col", code: "$let[id;$createMessageCollector[200;;got $message $guildCount;5s;1]]" }],
      { sandbox: true },
    )
    s.discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", type: 0, guild_id: "400" }],
    })
    s.discord.dispatch("GUILD_CREATE", { id: "401", name: "Other", roles: [], members: [], channels: [] })
    await waitFor(() => s.client.cache.raw.guilds.size === 2)
    s.discord.message("!col")
    await sleep(30)
    s.discord.dispatch("MESSAGE_CREATE", {
      id: "o1",
      channel_id: "200",
      guild_id: "401",
      content: "other",
      author: { id: "301", username: "x" },
    })
    say(s.discord, "mine")
    await waitFor(() => s.discord.posts.length === 1)
    await sleep(30)
    expect(s.discord.posts.map((p) => p.body.content)).toEqual(["got mine 1"])
  })
})

test("the README's multi-line $paginate works as written", async () => {
  const { discord } = await start([
    {
      name: "rules",
      code: "$paginate[5m;\n  $title[Rules 1/2]$description[Be kind];\n  $title[Rules 2/2]$description[No spam]\n]",
    },
  ])
  discord.message("!rules")
  await waitFor(() => discord.posts.length === 1)
  const body = discord.posts[0]?.body as { content: string; embeds: { title: string }[] }
  expect(body.embeds[0]?.title).toBe("Rules 1/2")
  expect(body.content.trim()).toBe("")
})

test("a full collector budget refuses $paginate before it sends anything", async () => {
  const before = Resources.limits.collectors
  Resources.limits.collectors = 0
  try {
    const { discord, errors } = await start([{ name: "book", code: "$paginate[1s;a;b]" }])
    discord.message("!book")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("too many collectors")
    expect(discord.posts).toEqual([])
  } finally {
    Resources.limits.collectors = before
  }
})
