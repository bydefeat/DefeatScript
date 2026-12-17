import { describe, expect, test } from "bun:test"
import { defineFunction } from "@/core"
import { discord as data } from "@/discord/data"
import { memoryStore } from "@/store"
import { reply, start, waitFor } from "@/test/harness"

const seen: { type: string; event: unknown; old: unknown }[] = []
const record = defineFunction({
  name: "$record",
  args: [],
  run: (ctx) => {
    const { command, event, old } = data(ctx)
    seen.push({ type: command?.type ?? "", event, old })
  },
})

const on = (...types: string[]) => types.map((type) => ({ type, code: "$record" }) as never)

describe("derived events", () => {
  test("emoji create, update and delete are diffed from the guild cache", async () => {
    seen.length = 0
    const { discord } = await start(on("emojiCreate", "emojiUpdate", "emojiDelete"), { functions: [record] })
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "D",
      roles: [],
      channels: [],
      emojis: [
        { id: "1", name: "a" },
        { id: "2", name: "b" },
      ],
    })
    discord.dispatch("GUILD_EMOJIS_UPDATE", {
      guild_id: "400",
      emojis: [
        { id: "1", name: "renamed" },
        { id: "3", name: "c" },
      ],
    })
    await waitFor(() => seen.length === 3)
    expect(seen.map((s) => s.type).sort()).toEqual(["emojiCreate", "emojiDelete", "emojiUpdate"])
    const update = seen.find((s) => s.type === "emojiUpdate")
    expect(update?.event).toEqual({ id: "1", name: "renamed", guild_id: "400" })
    expect(update?.old).toEqual({ id: "1", name: "a", guild_id: "400" })
  })

  test("sticker events", async () => {
    seen.length = 0
    const { discord } = await start(on("stickerCreate"), { functions: [record] })
    discord.dispatch("GUILD_CREATE", { id: "400", name: "D", roles: [], channels: [], stickers: [] })
    discord.dispatch("GUILD_STICKERS_UPDATE", { guild_id: "400", stickers: [{ id: "9", name: "s" }] })
    await waitFor(() => seen.length === 1)
    expect(seen[0]?.event).toEqual({ id: "9", name: "s", guild_id: "400" })
  })

  test("guild unavailable and available replace delete and create", async () => {
    seen.length = 0
    const { discord } = await start(on("guildUnavailable", "guildAvailable", "guildCreate", "guildDelete"), {
      functions: [record],
    })
    discord.dispatch("GUILD_CREATE", { id: "400", name: "D", roles: [], channels: [] })
    discord.dispatch("GUILD_DELETE", { id: "400", unavailable: true })
    discord.dispatch("GUILD_CREATE", { id: "400", name: "D", roles: [], channels: [] })
    await waitFor(() => seen.length === 3)
    expect(seen.map((s) => s.type)).toEqual(["guildCreate", "guildUnavailable", "guildAvailable"])
  })

  test("update events receive the cached old value", async () => {
    seen.length = 0
    const { discord } = await start(on("channelUpdate", "roleUpdate"), { functions: [record] })
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "D",
      roles: [{ id: "5", name: "old role" }],
      channels: [{ id: "200", name: "general", type: 0 }],
    })
    discord.dispatch("CHANNEL_UPDATE", { id: "200", name: "renamed", type: 0, guild_id: "400" })
    discord.dispatch("GUILD_ROLE_UPDATE", { guild_id: "400", role: { id: "5", name: "new role" } })
    await waitFor(() => seen.length === 2)
    expect((seen[0]?.old as { name: string } | undefined)?.name).toBe("general")
    expect((seen[1]?.old as { name: string } | undefined)?.name).toBe("old role")
  })
})

describe("lifecycle events", () => {
  test("shardReady fires on READY and shardDisconnect/shardReconnecting on reconnect", async () => {
    seen.length = 0
    const { discord } = await start(on("shardReady", "shardDisconnect", "shardReconnecting", "debug"), {
      functions: [record],
    })
    await waitFor(() => seen.some((s) => s.type === "shardReady"))
    discord.raw({ op: 7, d: null })
    await waitFor(() => seen.some((s) => s.type === "shardReconnecting") && discord.sockets.length === 2)
    discord.sockets[1]?.close(4000)
    await waitFor(() => seen.some((s) => s.type === "shardDisconnect"))
    expect(seen.some((s) => s.type === "debug")).toBe(true)
  })

  test("error commands run with the error message", async () => {
    seen.length = 0
    const { discord } = await start([...on("error"), { name: "bad", code: "$jsonParse[{]" }], {
      functions: [record],
    })
    discord.message("!bad")
    const message = () => seen.find((s) => s.type === "error")?.event as { message: string } | undefined
    await waitFor(() => message() !== undefined)
    expect(String(message()?.message)).toContain("Invalid JSON")
  })
})

describe("extensions", () => {
  test("register functions, run setup and receive raw dispatches", async () => {
    const raw: string[] = []
    const extension = {
      name: "probe",
      functions: [defineFunction({ name: "$probe", args: [], run: () => "probed" })],
      setup: (client: { listeners: Set<(e: string) => void> }) => {
        client.listeners.add((e) => raw.push(e))
      },
    }
    const { discord } = await start([{ name: "p", code: "$probe" }], { extensions: [extension] } as never)
    expect((await reply(discord, "!p"))?.content).toBe("probed")
    expect(raw).toContain("READY")
  })
})

test("extensions can provide the store, replace built-ins and declare events fired with emit", async () => {
  const store = memoryStore()
  const extension = {
    name: "db",
    store,
    events: ["variableUpdate"],
    functions: [defineFunction({ name: "$ping", args: [], run: () => "replaced" })],
  }
  const { discord, client } = await start(
    [
      { name: "p", code: "$ping" },
      { type: "variableUpdate", code: "$sendMessage[200;changed $event]" },
    ],
    { extensions: [extension] } as never,
  )
  expect(client.store).toBe(store)
  expect((await reply(discord, "!p"))?.content).toBe("replaced")
  client.emit("variableUpdate", { event: "coins" })
  await waitFor(() => discord.requests.some((r) => (r.body as { content?: string })?.content === "changed coins"))
})
