import { describe, expect, test } from "bun:test"
import type { Value } from "@/core"
import { memoryStore, type Store } from "@/store"
import { start, waitFor } from "@/test/harness"

const dm = (discord: Awaited<ReturnType<typeof start>>["discord"], content: string, user: string, channel: string) =>
  discord.dispatch("MESSAGE_CREATE", {
    id: `m${user}`,
    channel_id: channel,
    content,
    author: { id: user, username: `u${user}` },
  })

/** A store whose every call resolves later, like a network database. */
const slowStore = (): Store => {
  const inner = memoryStore()
  const later = <T>(fn: () => T) => new Promise<T>((r) => setTimeout(() => r(fn()), 5))
  return {
    get: (k) => later(() => inner.get(k) as Value | undefined),
    set: (k, v, ttl) => later(() => inner.set(k, v, ttl) as void),
    delete: (k) => later(() => inner.delete(k) as boolean),
    list: (p) => later(() => inner.list(p) as [string, Value][]),
  }
}

describe("guild variables in DMs", () => {
  test("each DM channel has its own guild variables", async () => {
    const { discord } = await start([
      { name: "set", code: "$setGuildVar[n;$message]$c[x]ok" },
      { name: "get", code: "[$getGuildVar[n;;none]]" },
    ])
    dm(discord, "!set one", "501", "801")
    await waitFor(() => discord.posts.length === 1)
    dm(discord, "!get", "502", "802")
    await waitFor(() => discord.posts.length === 2)
    dm(discord, "!get", "501", "801")
    await waitFor(() => discord.posts.length === 3)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["ok", "[none]", "[one]"])
  })
})

describe("cooldowns", () => {
  test("two runs at once on an async store: only one gets through", async () => {
    const { discord } = await start([{ name: "go", code: "$userCooldown[$authorID;1m;wait]went" }], {
      store: slowStore(),
    })
    for (let i = 0; i < 5; i++) discord.message("!go")
    await waitFor(() => discord.posts.length === 5)
    const contents = discord.posts.map((p) => p.body.content).sort()
    expect(contents).toEqual(["wait", "wait", "wait", "wait", "went"])
  })

  test("keys of different commands, types and IDs never collide", async () => {
    const { discord } = await start([
      { name: "a", code: "$cooldown[a_user_1_2;1m;busy]$userCooldown[1_2;1m;busy]$memberCooldown[1;2;1m;busy]free" },
      { name: "a_user", code: "$userCooldown[1;1m;busy]free" },
    ])
    discord.message("!a")
    await waitFor(() => discord.posts.length === 1)
    discord.message("!a_user")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["free", "free"])
  })
})

describe("$useChannel", () => {
  test("moves the output but not the channel the event happened in", async () => {
    const { discord } = await start([{ name: "log", code: "$useChannel[777]from $channelID" }])
    discord.message("!log")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]).toMatchObject({ channel: "777", body: { content: "from 200" } })
  })

  test("$send follows $useChannel", async () => {
    const { discord } = await start([{ name: "s", code: "$useChannel[778]$send[hi]" }])
    discord.message("!s")
    await waitFor(() => discord.posts.length >= 1)
    expect(discord.posts[0]).toMatchObject({ channel: "778", body: { content: "hi" } })
  })
})
