import { expect, test } from "bun:test"
import { memoryStore } from "@/store"
import { reply, start, waitFor } from "@/test/harness"

const posts = (discord: { requests: { method: string; path: string; body?: unknown }[] }) =>
  discord.requests.filter((r) => r.method === "POST" && r.path === "/channels/200/messages")

test("prefix written as code and case-insensitive prefixes", async () => {
  const { discord } = await start([{ name: "hi", code: "hello" }], {
    prefixes: ["$if[$guildID==400;?;!]", "DS "],
    prefixCaseInsensitive: true,
  })
  expect((await reply(discord, "?hi"))?.content).toBe("hello")
  expect((await reply(discord, "ds hi"))?.content).toBe("hello")
})

test("guildOnly and restrictions", async () => {
  const { discord } = await start(
    [
      { name: "g", code: "guild", guildOnly: true },
      { name: "a", code: "any" },
    ],
    { restrictions: { userIDs: ["300"] } },
  )
  discord.raw({
    op: 0,
    t: "MESSAGE_CREATE",
    s: 99,
    d: { id: "1", channel_id: "200", content: "!g", author: { id: "300" } },
  })
  discord.message("!a", { id: "999", username: "stranger" })
  expect((await reply(discord, "!g"))?.content).toBe("guild")
  expect(posts(discord).length).toBe(1)
})

test("respondOnEdit reruns prefix commands for recent edits", async () => {
  const { discord } = await start([{ name: "e", code: "edited" }], { respondOnEdit: 60_000 })
  const id = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString()
  const edit = { channel_id: "200", guild_id: "400", content: "!e", author: { id: "300" } }
  discord.dispatch("MESSAGE_UPDATE", { ...edit, id, edited_timestamp: new Date().toISOString() })
  await waitFor(() => posts(discord).length === 1)
  discord.dispatch("MESSAGE_UPDATE", {
    id: "100",
    channel_id: "200",
    guild_id: "400",
    content: "!e",
    author: { id: "300" },
  })
  await new Promise((r) => setTimeout(r, 50))
  expect(posts(discord).length).toBe(1)
})

test("$schedule persists, fires into the original channel and can be cancelled", async () => {
  const store = memoryStore()
  const { discord, client } = await start(
    [
      { name: "s", code: "$schedule[later;50ms;fired $sum[1;2]]$schedule[never;1h;nope]$cancelSchedule[never]queued" },
      { name: "left", code: "$scheduleTimeLeft[never]" },
    ],
    { store },
  )
  expect((await reply(discord, "!s"))?.content).toBe("queued")
  expect(await client.store.list("schedule:")).toHaveLength(1)
  await waitFor(() => posts(discord).some((p) => (p.body as { content: string }).content === "fired 3"))
  expect(await client.store.list("schedule:")).toHaveLength(0)
  expect((await reply(discord, "!left"))?.content).toBe("-1")
})

test("$schedule code is checked at compile time", async () => {
  await expect(start([{ name: "bad", code: "$schedule[x;1s;$notAFunction]" }])).rejects.toThrow("Unknown function")
})

test("scheduled entries in the store resume after a restart", async () => {
  const store = memoryStore()
  await store.set("schedule:boot", { code: "resumed", at: Date.now() + 30, channel: "200" })
  const { discord } = await start([], { store })
  await waitFor(() => posts(discord).some((p) => (p.body as { content: string }).content === "resumed"))
})

test("timeout aborts long runs", async () => {
  const errors: unknown[] = []
  const { discord } = await start([{ name: "slow", code: "$wait[200ms]$loop[50;x]" }], {
    timeout: 50,
    onError: (e) => errors.push(e),
  })
  discord.message("!slow")
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain("aborted")
})

test("invite tracking records who invited a new member", async () => {
  const { discord } = await start(
    [{ type: "guildMemberAdd", code: "$sendMessage[200;$inviterID[$guildID;$authorID]]" }],
    { trackInvites: true },
  )
  discord.routes.set("GET /guilds/400/invites", [{ code: "abc", uses: 1, inviter: { id: "77" } }])
  discord.dispatch("GUILD_CREATE", { id: "400", name: "D", roles: [], channels: [] })
  await waitFor(() => discord.requests.some((r) => r.path === "/guilds/400/invites"))
  discord.routes.set("GET /guilds/400/invites", [{ code: "abc", uses: 2, inviter: { id: "77" } }])
  discord.dispatch("GUILD_MEMBER_ADD", { guild_id: "400", user: { id: "300" } })
  await waitFor(() => posts(discord).some((p) => (p.body as { content: string }).content === "77"))
})

test("errors in prefix code are reported", async () => {
  const errors: unknown[] = []
  const { discord } = await start([{ name: "x", code: "x" }], {
    prefixes: ["$sum[$message;1]"],
    onError: (e) => errors.push(e),
  })
  discord.message("hello")
  await waitFor(() => errors.length === 1)
})
