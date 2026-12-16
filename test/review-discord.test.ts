import { expect, spyOn, test } from "bun:test"
import { Gateway, Rest } from "@/discord"
import { schedule } from "@/discord/schedule"
import { fakeDiscord, reply, start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("a destroyed gateway never opens a socket from a pending connect", async () => {
  const discord = fakeDiscord()
  const gateway = new Gateway({
    token: "t",
    intents: 0,
    url: `${discord.api.replace("http", "ws").replace("/api", "")}/gateway`,
    onDispatch: () => {},
    onError: () => {},
  })
  gateway.destroy()
  gateway.connect()
  await sleep(50)
  expect(discord.sockets).toHaveLength(0)
  discord.stop()
})

test("invalid session followed by a server close identifies only once", async () => {
  const random = spyOn(Math, "random").mockReturnValue(0)
  try {
    const { discord } = await start([])
    discord.raw({ op: 9, d: false })
    await sleep(20)
    discord.sockets[0]?.close(4000)
    await sleep(1200)
    expect(discord.received.filter((p) => p.op === 2)).toHaveLength(2)
    expect(discord.sockets).toHaveLength(2)
  } finally {
    random.mockRestore()
  }
})

test("fatal close after a re-identify is reported, not swallowed", async () => {
  const { discord, errors } = await start([])
  discord.sockets[0]?.close(4007)
  await waitFor(() => discord.received.filter((p) => p.op === 2).length === 2)
  await waitFor(() => discord.sockets.length === 2)
  discord.sockets[1]?.close(4014)
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain("4014")
})

test("a throwing dispatch listener is reported and the client keeps working", async () => {
  const { discord, client, errors } = await start([{ name: "t", code: "ok" }])
  client.listeners.add((event) => {
    if (event === "TYPING_START") throw new Error("listener broke")
  })
  discord.dispatch("TYPING_START", {})
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain("listener broke")
  expect((await reply(discord, "!t"))?.content).toBe("ok")
})

test("schedule timers are cleared on destroy", async () => {
  const { discord, client } = await start([])
  await schedule(client, "x", { code: "late", at: Date.now() + 50, channel: "200" })
  client.destroy()
  await sleep(120)
  expect(discord.posts).toHaveLength(0)
})

test("rest rejects paths that escape their route", async () => {
  const discord = fakeDiscord()
  const rest = new Rest("t", discord.api)
  for (const id of ["../../2", "%2e%2E/x", "..\\2", "2#", "..?x=/y"])
    await expect(rest.request("DELETE", `/channels/1/messages/${id}`)).rejects.toThrow("Invalid Discord API path")
  expect(discord.requests).toHaveLength(0)
  discord.routes.set("GET /guilds/1", { id: "1" })
  expect(await rest.request("GET", "/guilds/1?with_counts=true")).toEqual({ id: "1" })
  discord.stop()
})

test("rest only remembers exhausted buckets", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      new Response(null, {
        status: 204,
        headers: {
          "x-ratelimit-remaining": new URL(req.url).pathname.endsWith("/last") ? "0" : "4",
          "x-ratelimit-reset-after": "0.05",
        },
      }),
  })
  const rest = new Rest("t", `http://localhost:${server.port}`)
  for (let i = 0; i < 5; i++) await rest.request("POST", `/interactions/1/token${i}/callback`)
  const buckets = (rest as unknown as { buckets: Map<string, unknown> }).buckets
  expect(buckets.size).toBe(0)
  await rest.request("POST", "/x/last")
  expect(buckets.size).toBe(1)
  const before = Date.now()
  await rest.request("POST", "/x/last")
  expect(Date.now() - before).toBeGreaterThanOrEqual(30)
  server.stop(true)
})

test("guild channel list follows channel create, update and delete", async () => {
  const { discord, client } = await start([])
  discord.dispatch("GUILD_CREATE", { id: "400", roles: [], channels: [{ id: "1", name: "a" }] })
  discord.dispatch("CHANNEL_CREATE", { id: "2", guild_id: "400", name: "b" })
  discord.dispatch("CHANNEL_UPDATE", { id: "1", guild_id: "400", name: "a2" })
  discord.dispatch("CHANNEL_DELETE", { id: "2", guild_id: "400" })
  await waitFor(() => !client.cache.channels.has("2") && client.cache.channels.get("1")?.name === "a2")
  expect(client.cache.guilds.get("400")?.channels?.map((c) => c.name)).toEqual(["a2"])
})

test("interaction errors run error commands like other errors", async () => {
  const { discord, errors } = await start([
    { type: "interactionCreate", code: "$jsonParse[{]" },
    { type: "error", code: "$sendMessage[200;caught]" },
  ])
  discord.dispatch("INTERACTION_CREATE", { id: "9", application_id: "1", type: 3, token: "tk", data: {} })
  await waitFor(() => errors.length === 1 && discord.posts.length === 1)
  expect(discord.posts[0]?.body.content).toBe("caught")
})

test("respondOnEdit ignores updates that are not edits, such as link embeds", async () => {
  const { discord } = await start([{ name: "e", code: "edited" }], { respondOnEdit: 60_000 })
  const id = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString()
  const message = { id, channel_id: "200", guild_id: "400", content: "!e", author: { id: "300" } }
  discord.dispatch("MESSAGE_UPDATE", { ...message, edited_timestamp: null, embeds: [{ url: "https://x" }] })
  await sleep(50)
  expect(discord.posts).toHaveLength(0)
  discord.dispatch("MESSAGE_UPDATE", { ...message, edited_timestamp: new Date().toISOString() })
  await waitFor(() => discord.posts.length === 1)
})
