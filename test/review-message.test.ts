import { expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Container } from "@/discord/container"
import { Rest } from "@/discord/rest"
import { bulk, message } from "@/discord/shared/state"
import { reply, start, waitFor } from "@/test/harness"

const E = "123456789012345678"

test("$addSticker sends multipart fields and a file part, not payload_json", async () => {
  const path = join(tmpdir(), `defeat-sticker-${Date.now()}.png`).replaceAll("\\", "/")
  await writeFile(path, new Uint8Array([137, 80, 78, 71]))
  const { discord, client } = await start([{ name: "s", code: `$addSticker[400;${path};wave;smile;hi]` }], {
    allowUnsafe: true,
  })
  const calls: unknown[][] = []
  const original = client.rest.request.bind(client.rest)
  client.rest.request = ((...a: Parameters<typeof original>) => {
    if (!a[1].endsWith("/stickers")) return original(...a)
    calls.push(a)
    return Promise.resolve({ id: "5" })
  }) as typeof client.rest.request
  expect((await reply(discord, "!s"))?.content).toBe("5")
  const [method, route, form, , files] = calls[0] as [string, string, FormData, unknown, unknown]
  expect([method, route, files]).toEqual(["POST", "/guilds/400/stickers", undefined])
  expect(form).toBeInstanceOf(FormData)
  expect([form.get("name"), form.get("tags"), form.get("description"), form.has("payload_json")]).toEqual([
    "wave",
    "smile",
    "hi",
    false,
  ])
  expect((form.get("file") as File).name).toBe("sticker.png")
})

test("Rest sends a FormData body untouched as multipart", async () => {
  let seen: FormData | undefined
  let type = ""
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      type = req.headers.get("content-type") ?? ""
      seen = await req.formData()
      return Response.json({ id: "1" })
    },
  })
  const form = new FormData()
  form.append("name", "x")
  await new Rest("t", `http://localhost:${server.port}`).request("POST", "/guilds/1/stickers", form)
  server.stop(true)
  expect(type).toStartWith("multipart/form-data")
  expect(seen?.get("name")).toBe("x")
})

test("embed index outside 0-9 is an error instead of a hang or crash", async () => {
  const { discord, errors } = await start([
    { name: "a", code: "$description[x;1000000000]" },
    { name: "b", code: "$title[x;;-1]" },
  ])
  discord.message("!a")
  discord.message("!b")
  await waitFor(() => errors.length === 2)
  for (const e of errors) expect(String(e)).toContain("Embed index")
})

test("empty footer, author and embed URL are removed, not sent invalid", async () => {
  const { discord } = await start([
    {
      name: "e",
      code: "$let[n;]$title[x]$footer[a]$footer[$get[n]]$author[b]$author[$get[n]]$embedURL[https://x.dev]$embedURL[$get[n]]",
    },
  ])
  expect((await reply(discord, "!e"))?.embeds).toEqual([{ title: "x" }])
})

test("re-enabling all user/role mentions drops the explicit ID lists", async () => {
  const { discord } = await start([
    { name: "m", code: "hi$enableUserMentions[1;2]$enableRoleMentions[;3]$enableUserMentions$enableRoleMentions" },
  ])
  expect((await reply(discord, "!m"))?.allowed_mentions).toEqual({ parse: ["users", "roles"], replied_user: false })
})

test("reactions accept the a:name:id identifier form", async () => {
  const { discord } = await start([{ name: "r", code: `$addMessageReactions[200;100;a:ok:${E};<:ok:${E}>]` }])
  discord.routes.set(`PUT /channels/200/messages/100/reactions/ok%3A${E}/@me`, null)
  expect((await reply(discord, "!r"))?.content).toBe("2")
})

test("$deleteMessage bulk-deletes in chunks of 100 and deletes a lone leftover singly", async () => {
  const ids = Array.from({ length: 201 }, (_, i) => String(1000 + i))
  const { discord } = await start([{ name: "d", code: `$deleteMessage[200;${ids.join(";")}]` }])
  discord.routes.set("POST /channels/200/messages/bulk-delete", null)
  discord.routes.set("DELETE /channels/200/messages/1200", null)
  expect((await reply(discord, "!d"))?.content).toBe("201")
  const sizes = discord.requests
    .filter((r) => r.path.endsWith("bulk-delete"))
    .map((r) => (r.body as { messages: string[] }).messages.length)
  expect(sizes).toEqual([100, 100])
})

test("$noMentionMessage with an end index joins words like $message", async () => {
  const { discord } = await start([{ name: "n", code: "$noMentionMessage[0;2]" }])
  expect((await reply(discord, `!n <@${E}> a b c`))?.content).toBe("a b")
})

test("state sticker URLs keep the sticker format", () => {
  const items = [{ id: E, name: "s", format_type: 4 }]
  const m = { sticker_items: items } as never
  expect(message.stickers(m, ",")).toBe(`https://cdn.discordapp.com/stickers/${E}.gif`)
  expect(bulk.stickers([{ sticker_items: items }] as never, ",")).toBe(`https://cdn.discordapp.com/stickers/${E}.gif`)
})

test("$editApplicationEmoji drops the cached application emoji list", async () => {
  const { discord } = await start([
    { name: "e", code: `$getApplicationEmojis[name;,]$editApplicationEmoji[${E};new]$getApplicationEmojis[name;,]` },
  ])
  discord.routes.set("GET /applications/1/emojis", { items: [{ id: E, name: "old" }] })
  discord.routes.set(`PATCH /applications/1/emojis/${E}`, {})
  await reply(discord, "!e")
  await waitFor(() => discord.requests.filter((r) => r.path === "/applications/1/emojis").length === 2)
})

test("local file paths are refused without allowUnsafe", async () => {
  const { discord, errors } = await start([{ name: "f", code: "$attachment[.env;x.txt]" }])
  discord.message("!f")
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain("allowUnsafe")
})

test("embeds with only cleared fields count as empty, v2 messages omit content and embeds", async () => {
  const c = new Container()
  c.content = "hi"
  c.embeds.push({ description: undefined })
  expect(c.payload()?.embeds).toEqual([])
  const { discord } = await start([{ name: "v", code: "$addTextDisplay[hey]" }])
  const v2 = await reply(discord, "!v")
  expect([v2?.content, v2?.embeds, v2?.flags]).toEqual([undefined, undefined, 32768])
})

test("destroy clears pending $deleteIn timers, the user cache stays bounded", async () => {
  const { discord, client } = await start([{ name: "d", code: "bye$deleteIn[1m]" }])
  expect((await reply(discord, "!d"))?.content).toBe("bye")
  const timers = (client as unknown as { timers: Set<unknown> }).timers
  expect(timers.size).toBe(1)
  client.destroy()
  expect(timers.size).toBe(0)
  for (let i = 0; i < 10_000; i++) client.cache.users.set(String(i), { id: String(i) } as never)
  client.rest.request = (() => Promise.resolve({ id: "x" })) as typeof client.rest.request
  await client.fetchUser("x")
  expect([client.cache.users.size, client.cache.users.has("0"), client.cache.users.has("x")]).toEqual([
    10_000,
    false,
    true,
  ])
})
