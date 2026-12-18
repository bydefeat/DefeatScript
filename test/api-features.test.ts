import { describe, expect, test } from "bun:test"
import { check, parse, Registry, stdlib } from "@/core"
import entitlement from "@/discord/modules/entitlement"
import { reply, start, waitFor } from "@/test/harness"

const guild = { id: "400", name: "Defeat", owner_id: "1", roles: [], channels: [{ id: "200", name: "vc", type: 2 }] }

const boot = async (code: string) => {
  const ctx = await start([{ name: "t", code }])
  ctx.discord.dispatch("GUILD_CREATE", guild)
  return ctx
}

const sent = (discord: Awaited<ReturnType<typeof boot>>["discord"], method: string, path: string) =>
  discord.requests.find((r) => r.method === method && r.path === path)

describe("guild moderation and settings", () => {
  test("$bulkBan bans in batches of 200 and counts the banned users", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(1000 + i)).join(";")
    const { discord } = await boot(`$bulkBan[400;60;raid;${ids}]`)
    discord.routes.set("POST /guilds/400/bulk-ban", { banned_users: ["1"], failed_users: [] })
    expect((await reply(discord, "!t"))?.content).toBe("2")
    const calls = discord.requests.filter((r) => r.path === "/guilds/400/bulk-ban")
    expect(calls.map((r) => (r.body as { user_ids: string[] }).user_ids.length)).toEqual([200, 50])
    expect(calls[0]?.body).toMatchObject({ delete_message_seconds: 60 })
    expect(calls[0]?.reason).toBe("raid")
  })

  test("onboarding and welcome screen are read as JSON and edited from JSON", async () => {
    const { discord } = await boot(
      '$guildOnboarding[400] $guildWelcomeScreen[400] $editGuildOnboarding[400;{"enabled":true}] $editGuildWelcomeScreen[400;{"description":"hi"};why]',
    )
    discord.routes.set("GET /guilds/400/onboarding", { guild_id: "400", enabled: false })
    discord.routes.set("GET /guilds/400/welcome-screen", { description: "yo", welcome_channels: [] })
    discord.routes.set("PUT /guilds/400/onboarding", { guild_id: "400", enabled: true })
    discord.routes.set("PATCH /guilds/400/welcome-screen", { description: "hi" })
    expect((await reply(discord, "!t"))?.content).toBe(
      '{"guild_id":"400","enabled":false} {"description":"yo","welcome_channels":[]} true true',
    )
    expect(sent(discord, "PUT", "/guilds/400/onboarding")?.body).toEqual({ enabled: true })
    expect(sent(discord, "PATCH", "/guilds/400/welcome-screen")?.reason).toBe("why")
  })

  test("$sendSoundboardSound posts the sound and its source guild", async () => {
    const { discord } = await boot("$sendSoundboardSound[200;600;401]")
    discord.routes.set("POST /channels/200/send-soundboard-sound", null)
    expect((await reply(discord, "!t"))?.content).toBe("true")
    expect(sent(discord, "POST", "/channels/200/send-soundboard-sound")?.body).toEqual({
      sound_id: "600",
      source_guild_id: "401",
    })
  })

  test("$createInvite gives roles and $createTargetedInvite limits who can join", async () => {
    const { discord } = await boot("$createInvite[200;;;;500;501] $createTargetedInvite[200;1;;;7;8]")
    discord.routes.set("POST /channels/200/invites", { code: "abc" })
    expect((await reply(discord, "!t"))?.content).toBe("abc abc")
    const bodies = discord.requests.filter((r) => r.path === "/channels/200/invites").map((r) => r.body)
    expect(bodies[0]).toMatchObject({ role_ids: ["500", "501"] })
    expect(bodies[1]).toMatchObject({ max_uses: 1, target_user_ids: ["7", "8"] })
  })

  test("$createInvite without role IDs compiles and runs as before 1.6.0", async () => {
    const code = "$createInvite[200] $createInvite[200;10;3600] $createInvite[200;;;why]"
    const { discord } = await boot(code)
    discord.routes.set("POST /channels/200/invites", { code: "abc" })
    expect((await reply(discord, "!t"))?.content).toBe("abc abc abc")
    const bodies = discord.requests.filter((r) => r.path === "/channels/200/invites").map((r) => r.body)
    expect(bodies[1]).toMatchObject({ max_uses: 10, max_age: 3600 })
    expect(bodies.every((b) => !(b as { role_ids?: unknown }).role_ids)).toBe(true)
  })

  test("$createTargetedInvite without users is an error, not an open invite", async () => {
    const { discord, errors } = await boot("$createTargetedInvite[200;1;;;]")
    discord.message("!t")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("needs at least one user ID")
    expect(discord.requests.some((r) => r.path === "/channels/200/invites")).toBe(false)
  })
})

describe("monetization", () => {
  test("SKUs, subscriptions and test entitlements", async () => {
    const { discord } = await boot(
      "$getSKUs[name;,] $getSKUs[type;+] $getSKUSubscriptions[50;9;status;,] $getSKUSubscription[50;70;periodEndTimestamp] $createTestEntitlement[50;400;Guild] $deleteTestEntitlement[80]",
    )
    discord.routes.set("GET /applications/1/skus", [
      { id: "50", name: "Pro", type: 5, flags: 256 },
      { id: "51", name: "Gem", type: 3, flags: 4 },
    ])
    discord.routes.set("GET /skus/50/subscriptions", [{ id: "70", status: 2 }])
    discord.routes.set("GET /skus/50/subscriptions/70", { id: "70", current_period_end: "2026-01-01T00:00:00.000Z" })
    discord.routes.set("POST /applications/1/entitlements", { id: "80" })
    discord.routes.set("DELETE /applications/1/entitlements/80", null)
    expect((await reply(discord, "!t"))?.content).toBe(
      `Pro,Gem Subscription+Consumable Ending ${Date.parse("2026-01-01T00:00:00.000Z")} 80 true`,
    )
    expect(sent(discord, "POST", "/applications/1/entitlements")?.body).toEqual({
      sku_id: "50",
      owner_id: "400",
      owner_type: 1,
    })
  })

  test("monetization functions are admin and refused in sandbox", () => {
    const source = "$getSKUs $createTestEntitlement[1;2] $deleteTestEntitlement[3] $getSKUSubscriptions[1]"
    const registry = new Registry(...stdlib, entitlement)
    expect(check(parse(source), registry, source, { sandbox: true }).map((e) => e.code)).toEqual([
      "admin",
      "admin",
      "admin",
      "admin",
    ])
  })
})
