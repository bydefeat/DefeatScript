import { describe, expect, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

const guild = {
  id: "400",
  name: "Defeat's Cool Server",
  owner_id: "300",
  premium_tier: 2,
  features: ["PARTNERED"],
  emojis: [
    { id: "11", name: "a", animated: true },
    { id: "12", name: "b" },
  ],
  roles: [
    { id: "400", position: 0 },
    { id: "21", position: 3 },
    { id: "22", position: 1, tags: { premium_subscriber: null } },
  ],
  channels: [
    { id: "200", type: 0 },
    { id: "201", type: 2 },
  ],
  system_channel_flags: 5,
  mfa_level: 1,
  icon: "abc",
}

const boot = async (code: string) => {
  const ctx = await start([{ name: "t", code }])
  ctx.discord.dispatch("GUILD_CREATE", guild)
  await waitFor(() => ctx.client.cache.guilds.has("400"))
  return ctx
}

describe("guild", () => {
  test("getters read the cached guild with and without brackets", async () => {
    const { discord } = await boot(
      "$guildName|$guildNameAcronym|$guildOwnerID[400]|$guildEmojiLimit|$guildPartnered|$guildMFALevel|$guildHighestRoleID|$guildLowestRoleID|$guildBoostRoleID|$guildEmojiCount[400;animated]|$guildChannelCount[400;GuildVoice]|$guildSystemChannelFlags[400;,]|$guildHasFeatures[400;Partnered]|$guildIcon[400;64]|$guildID[Defeat's Cool Server]|$guildRoleIDs[400;,;false]",
    )
    const body = await reply(discord, "!t")
    expect(body?.content).toBe(
      "Defeat's Cool Server|DCS|300|300|true|Elevated|21|22|22|1|1|SuppressJoinNotifications,SuppressGuildReminderNotifications|true|https://cdn.discordapp.com/icons/400/abc.png?size=64|400|21,22",
    )
  })

  test("setters patch the guild with the audit log reason", async () => {
    const { discord } = await boot(
      "$setAuditLogReason[cleanup]$setGuildName[400;New]$setGuildVerificationLevel[400;High]$setGuildPreferredLocale[400;EnglishUS;why]",
    )
    discord.routes.set("PATCH /guilds/400", { id: "400" })
    await reply(discord, "!t")
    const patches = discord.requests.filter((r) => r.method === "PATCH")
    expect(patches.map((r) => [r.body, r.reason])).toEqual([
      [{ name: "New" }, "cleanup"],
      [{ verification_level: 3 }, "cleanup"],
      [{ preferred_locale: "en-US" }, "why"],
    ])
  })

  test("invites and properties", async () => {
    const { discord } = await boot("$getInvite[abc;authorID] $inviteExists[nope] $guildInvites[400;code;,]")
    discord.routes.set("GET /invites/abc", { code: "abc", inviter: { id: "9" } })
    discord.routes.set("GET /guilds/400/invites", [{ code: "x" }, { code: "y" }])
    expect((await reply(discord, "!t"))?.content).toBe("9 false x,y")
  })
})

describe("automod, events and audit log", () => {
  test("automod builder feeds the create request and is reset afterwards", async () => {
    const { discord } = await boot(
      "$setAutomodKeywordFilter[bad;worse]$setAutomodPresets[Slurs]$setAutomodAction[Timeout;;60]$createAutomodRule[400;rule;Keyword;MessageSend]",
    )
    discord.routes.set("POST /guilds/400/auto-moderation/rules", { id: "77" })
    expect((await reply(discord, "!t"))?.content).toBe("77")
    expect(discord.requests.find((r) => r.method === "POST" && r.path.includes("auto-moderation"))?.body).toEqual({
      trigger_metadata: { keyword_filter: ["bad", "worse"], presets: [3] },
      actions: [{ type: 3, metadata: { duration_seconds: 60 } }],
      name: "rule",
      trigger_type: 1,
      event_type: 1,
      enabled: true,
    })
  })

  test("scheduled event create and audit log lookup", async () => {
    const { discord } = await boot(
      "$setScheduledEventLocation[Park]$createScheduledEvent[400;Meet;;External;0;3600000] $fetchAuditLog[400;MemberBanAdd;executorID]",
    )
    discord.routes.set("POST /guilds/400/scheduled-events", { id: "88" })
    discord.routes.set("GET /guilds/400/audit-logs", {
      audit_log_entries: [{ id: "1", user_id: "5", action_type: 22 }],
    })
    expect((await reply(discord, "!t"))?.content).toBe("88 5")
    expect(discord.requests.find((r) => r.path === "/guilds/400/scheduled-events")?.body).toMatchObject({
      entity_metadata: { location: "Park" },
      entity_type: 3,
      scheduled_start_time: "1970-01-01T00:00:00.000Z",
      scheduled_end_time: "1970-01-01T01:00:00.000Z",
    })
    expect(discord.requests.some((r) => r.path === "/guilds/400/audit-logs")).toBe(true)
  })
})
