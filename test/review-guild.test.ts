import { describe, expect, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

const guild = {
  id: "400",
  name: "Defeat",
  owner_id: "1",
  features: ["VIP_REGIONS"],
  emojis: [],
  roles: [
    { id: "400", name: "@everyone", permissions: "0" },
    { id: "500", name: "Mod", permissions: "0" },
  ],
  channels: [
    {
      id: "201",
      name: "locked",
      type: 0,
      permission_overwrites: [{ id: "500", type: 0, allow: String(1 << 11), deny: String(1 << 6) }],
    },
  ],
}

const boot = async (code: string) => {
  const ctx = await start([{ name: "t", code }])
  ctx.discord.dispatch("GUILD_CREATE", guild)
  await waitFor(() => ctx.client.cache.guilds.has("400"))
  return ctx
}

const snowflake = (ms: number) => String(BigInt(ms - 1420070400000) << 22n)

describe("review: channel and guild", () => {
  test("$addChannelPerms and $deleteChannelPerms keep the other bits of the overwrite", async () => {
    const { discord } = await boot("$addChannelPerms[201;500;ViewChannel]$deleteChannelPerms[201;500;AddReactions]")
    discord.routes.set("PUT /channels/201/permissions/500", null)
    discord.message("!t")
    await waitFor(() => discord.requests.filter((r) => r.method === "PUT").length === 2)
    expect(discord.requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([
      { allow: String((1 << 10) | (1 << 11)), deny: String(1 << 6), type: 0 },
      { allow: String(1 << 11), deny: "0", type: 0 },
    ])
  })

  test("$setAuditLogReason reaches channel and soundboard requests", async () => {
    const { discord } = await boot("$setAuditLogReason[why]$setChannelName[201;x]$editSoundboardSound[400;600;boom]")
    discord.routes.set("PATCH /channels/201", { id: "201" })
    discord.routes.set("PATCH /guilds/400/soundboard-sounds/600", { sound_id: "600" })
    discord.message("!t")
    await waitFor(() => discord.requests.filter((r) => r.method === "PATCH").length === 2)
    expect(discord.requests.filter((r) => r.method === "PATCH").map((r) => r.reason)).toEqual(["why", "why"])
  })

  test("$clearUserMessages pages backwards instead of refetching the newest messages", async () => {
    const { discord, client } = await boot("$clearUserMessages[201;9;150]")
    const now = Date.now()
    const page = Array.from({ length: 100 }, (_, i) => ({ id: snowflake(now - i * 1000), author: { id: "8" } }))
    discord.routes.set("GET /channels/201/messages", page)
    const paths: string[] = []
    const original = client.rest.request.bind(client.rest)
    client.rest.request = ((method: string, path: string, ...rest: never[]) => {
      if (method === "GET") paths.push(path)
      return original(method, path, ...rest)
    }) as typeof client.rest.request
    discord.message("!t")
    await waitFor(() => paths.filter((p) => p.startsWith("/channels/201/messages")).length === 2)
    expect(paths.filter((p) => p.startsWith("/channels/201/messages"))).toEqual([
      "/channels/201/messages?limit=100",
      `/channels/201/messages?limit=50&before=${page[99]?.id}`,
    ])
  })

  test("$guildHasFeatures maps acronym features like VIPRegions", async () => {
    const { discord } = await boot("$guildHasFeatures[400;VIPRegions]")
    expect((await reply(discord, "!t"))?.content).toBe("true")
  })

  test("audit log quarantine entries target a user", async () => {
    const { discord } = await boot("$fetchAuditLog[400;AutoModerationQuarantineUser;targetType]")
    discord.routes.set("GET /guilds/400/audit-logs", { audit_log_entries: [{ id: "1", action_type: 146 }] })
    expect((await reply(discord, "!t"))?.content).toBe("User")
  })

  test("$poll sends a whole number of hours", async () => {
    const { discord } = await boot("$poll[Q;30m]$pollAnswer[A]")
    expect((await reply(discord, "!t"))?.poll).toMatchObject({ duration: 1 })
  })
})
