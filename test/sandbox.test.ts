import { describe, expect, test } from "bun:test"
import { DefeatClient } from "@/discord"
import { checkRequest, withTenant } from "@/discord/sandbox"
import { start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const sandboxed = (code: string, extra = {}) =>
  start([{ name: "t", code }], { sandbox: true, ...extra }).then(async (s) => {
    s.discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    s.discord.dispatch("GUILD_CREATE", {
      id: "401",
      name: "Other",
      roles: [],
      members: [],
      channels: [{ id: "201", name: "other", type: 0, guild_id: "401" }],
    })
    await waitFor(() => s.client.cache.guilds.size === 2)
    return s
  })

describe("sandbox", () => {
  test("message search stays in the script's own guild", async () => {
    const { discord, errors } = await sandboxed("$searchMessagesCount[401;secret]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("outside this script's sandbox")
    expect(discord.requests.some((r) => r.path.includes("/messages/search"))).toBe(false)
  })

  test("a script acts on its own guild and not on another", async () => {
    const { discord, errors } = await sandboxed("$ban[$guildID;5]$ban[401;5]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("outside this script's sandbox")
    expect(discord.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["PUT /guilds/400/bans/5"])
  })

  test("messages go to the guild's own channels and DMs, not to another guild's", async () => {
    const { discord, errors } = await sandboxed("$sendMessage[200;mine]$sendMessage[201;theirs]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("/channels/201/messages")
    expect(discord.posts.map((p) => `${p.channel}:${p.body.content}`)).toEqual(["200:mine"])
  })

  test("guild arguments of other guilds are refused before anything is sent or read", async () => {
    const { discord, errors } = await sandboxed("$setGuildVar[k;1;401]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("Guild 401")
  })

  test("soundboard sounds come only from the script's own guild", async () => {
    const { discord, errors } = await sandboxed("$sendSoundboardSound[200;7;400]$sendSoundboardSound[200;7;401]")
    discord.routes.set("POST /channels/200/send-soundboard-sound", null)
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("Guild 401")
    const sent = discord.requests.filter((r) => r.path.endsWith("/send-soundboard-sound"))
    expect(sent.map((r) => r.body)).toEqual([{ sound_id: "7", source_guild_id: "400" }])
    const client = new DefeatClient({ token: "t", sandbox: true })
    client.cache.raw.channels.set("200", { id: "200", type: 0, guild_id: "400" } as never)
    const body = (source: string) => ({ sound_id: "7", source_guild_id: source })
    const send = (source: string) =>
      checkRequest(client, { guild: "400" }, "POST", "/channels/200/send-soundboard-sound", body(source))
    await send("400")
    await expect(send("401")).rejects.toThrow("Guild 401")
    client.destroy()
  })

  test("each guild has its own variables, global ones included", async () => {
    const { discord, client } = await sandboxed("$setGlobalVar[coins;5]$setUserVar[xp;9]ok")
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    expect(await client.baseStore.get("var:global:global:coins")).toBeUndefined()
    expect(await client.baseStore.get("tenant:400:var:global:global:coins")).toBe(5)
    expect(await client.baseStore.get("tenant:400:var:user:300:xp")).toBe(9)
  })

  test("detached code keeps the sandbox of the run that started it", async () => {
    const { discord, errors } = await sandboxed("$async[$wait[5ms]$ban[401;5]]$setTimeout[$ban[401;6];5ms]ok")
    discord.message("!t")
    await waitFor(() => errors.length === 2)
    for (const e of errors) expect(String(e)).toContain("Guild 401")
    expect(discord.requests.filter((r) => r.path.includes("/bans/"))).toHaveLength(0)
  })

  test("admin and unsafe functions are refused at compile time, even with allowUnsafe", () => {
    for (const code of ["$botDestroy", "$setStatus[online;playing;x]", "$updateCommands", "$exec[ls]"])
      expect(
        () => new DefeatClient({ token: "t", sandbox: true, allowUnsafe: true, commands: [{ name: "x", code }] }),
      ).toThrow(/disabled/)
    expect(() => new DefeatClient({ token: "t", commands: [{ name: "x", code: "$botDestroy" }] })).not.toThrow()
  })

  test("$callFunction cannot reach admin functions either", async () => {
    const { discord, errors } = await sandboxed("$callFunction[botDestroy]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("sandbox")
  })

  test("route rules", async () => {
    const client = new DefeatClient({ token: "t", sandbox: true })
    client.cache.channels.set("200", { id: "200", type: 0, guild_id: "400" } as never)
    client.cache.channels.set("9", { id: "9", type: 1 } as never)
    const home = { guild: "400" }
    const ok = async (method: string, path: string) => {
      await checkRequest(client, home, method, path)
      return true
    }
    const refused = async (method: string, path: string) => {
      try {
        await checkRequest(client, home, method, path)
      } catch {
        return true
      }
      return false
    }
    expect(await ok("PATCH", "/guilds/400/members/5")).toBe(true)
    expect(await ok("POST", "/channels/200/messages")).toBe(true)
    expect(await ok("POST", "/channels/9/messages")).toBe(true)
    expect(await ok("POST", "/interactions/1/tok/callback")).toBe(true)
    expect(await ok("PATCH", "/webhooks/1/tok/messages/@original")).toBe(true)
    expect(await ok("GET", "/users/5")).toBe(true)
    expect(await ok("PUT", "/applications/1/guilds/400/commands")).toBe(true)
    for (const [m, p] of [
      ["PATCH", "/guilds/401"],
      ["PATCH", "/users/@me"],
      ["GET", "/users/@me/guilds"],
      ["PUT", "/applications/1/commands"],
      ["POST", "/guilds"],
      ["DELETE", "/users/@me/guilds/401"],
    ])
      expect(await refused(m as string, p as string)).toBe(true)
    client.destroy()
  })

  test("the reply itself is confined: $useChannel cannot send the output to another guild", async () => {
    const { discord, errors } = await sandboxed("$useChannel[201]hello")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("/channels/201/messages")
    expect(discord.posts).toHaveLength(0)
  })

  test("the cache shows a script only its own guild", async () => {
    const { discord } = await sandboxed("$guildCount|$guildNames[,]|$guildExists[401]")
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("1|Home|false")
  })

  test("another guild's cached channels and guild are not read from the cache", async () => {
    const { client } = await sandboxed("ok")
    await withTenant({ guild: "400" }, async () => {
      expect(client.cache.channels.get("201")).toBeUndefined()
      expect(client.cache.channels.get("200")?.name).toBe("general")
      expect([...client.cache.channels.keys()]).toEqual(["200"])
      expect(client.cache.guilds.has("401")).toBe(false)
      expect(client.cache.guilds.delete("401")).toBe(false)
      await expect(client.fetchChannel("201")).rejects.toThrow(/sandbox/)
    })
    expect(client.cache.channels.get("201")?.name).toBe("other")
    expect(client.cache.guilds.size).toBe(2)
  })

  test("a schedule fires as the guild that set it, and a tampered stored entry does not change that", async () => {
    const { discord, client, errors } = await sandboxed("$schedule[s;30ms;$ban[$guildID;5]$ban[401;6]]queued")
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    const [key, entry] = (await client.baseStore.list("schedule:"))[0] as [string, Record<string, unknown>]
    expect(key).toBe("schedule:400/s")
    await client.baseStore.set(key, { ...entry, guild: "401" } as never)
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("Guild 401")
    expect(discord.requests.filter((r) => r.path.includes("/bans/")).map((r) => r.path)).toEqual(["/guilds/400/bans/5"])
  })

  test("guild events run as the guild they are about", () => {
    const client = new DefeatClient({ token: "t", sandbox: true })
    expect(client.tenantOf({ event: { id: "400", name: "x" } }, "guildUpdate")).toEqual({ guild: "400" })
    expect(client.tenantOf({ event: { id: "5", guild_id: "400" } }, "channelUpdate")).toEqual({ guild: "400" })
    expect(client.tenantOf({ tenant: { guild: "7" }, event: { guild_id: "400" } })).toEqual({ guild: "7" })
    client.destroy()
  })

  test("an invite can be deleted only when it belongs to the guild", async () => {
    const client = new DefeatClient({ token: "t", sandbox: true })
    const guilds: Record<string, string> = { mine: "400", theirs: "401" }
    client.rest.request = (async (_m: string, path: string) => ({
      guild: { id: guilds[path.split("/").pop() as string] },
    })) as never
    const allowed = (path: string) =>
      checkRequest(client, { guild: "400" }, "DELETE", path).then(
        () => true,
        () => false,
      )
    expect(await allowed("/invites/mine")).toBe(true)
    expect(await allowed("/invites/theirs")).toBe(false)
    client.destroy()
  })

  test("bodies and DM channels", async () => {
    const client = new DefeatClient({ token: "t", sandbox: true })
    client.cache.raw.channels.set("200", { id: "200", type: 0, guild_id: "400" } as never)
    client.cache.raw.channels.set("201", { id: "201", type: 0, guild_id: "401" } as never)
    client.cache.raw.channels.set("9", { id: "9", type: 1 } as never)
    const home = { guild: "400" }
    const allowed = (method: string, path: string, body?: unknown) =>
      checkRequest(client, home, method, path, body).then(
        () => true,
        () => false,
      )
    expect(await allowed("POST", "/channels/200/messages", { message_reference: { channel_id: "200" } })).toBe(true)
    expect(await allowed("POST", "/channels/200/messages", { message_reference: { channel_id: "201" } })).toBe(false)
    expect(await allowed("POST", "/channels/200/messages", { message_reference: { guild_id: "401" } })).toBe(false)
    expect(await allowed("POST", "/channels/200/messages", { message_reference: { channel_id: "9" } })).toBe(false)
    expect(await allowed("PATCH", "/guilds/400/members/5", { channel_id: "200" })).toBe(true)
    expect(await allowed("PATCH", "/guilds/400/members/5", { channel_id: "201" })).toBe(false)
    expect(await allowed("POST", "/stage-instances", { channel_id: "200", topic: "x" })).toBe(true)
    expect(await allowed("POST", "/stage-instances", { channel_id: "201", topic: "x" })).toBe(false)
    expect(await allowed("POST", "/channels/200/followers", { webhook_channel_id: "201" })).toBe(false)
    expect(await allowed("POST", "/channels/9/messages", { content: "hi" })).toBe(true)
    expect(await allowed("POST", "/channels/9/typing")).toBe(true)
    expect(await allowed("GET", "/channels/9")).toBe(true)
    expect(await allowed("GET", "/channels/9/messages")).toBe(false)
    expect(await allowed("DELETE", "/channels/9/messages/1")).toBe(false)
    expect(await allowed("PATCH", "/channels/9/messages/1", { content: "x" })).toBe(false)
    expect(await allowed("DELETE", "/stage-instances/9")).toBe(false)
    client.destroy()
  })

  test("without sandbox nothing changes", async () => {
    const { discord } = await start([{ name: "t", code: "$ban[401;5]ok" }])
    discord.message("!t")
    await waitFor(() => discord.posts.length === 1)
    await sleep(10)
    expect(discord.requests.some((r) => r.path === "/guilds/401/bans/5")).toBe(true)
  })
})
