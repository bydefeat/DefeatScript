import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib } from "@/core"
import { Cache } from "@/discord/cache"
import entitlement from "@/discord/modules/entitlement"
import state from "@/discord/modules/state"
import { reply, start, waitFor } from "@/test/harness"

const exec = (code: string, data: Record<string, unknown>) =>
  run(compile(code, new Registry(...stdlib, state, entitlement)), {
    data: { client: { cache: new Cache(), user: { id: "1" } }, ...data },
  })

describe("state", () => {
  test("$newX and $oldX read the event and the old value", () => {
    const role = (name: string, color: number) => ({ id: "500", name, color, permissions: "8" })
    const out = exec("$oldRole[name] $newRole[name] $newRole[color] $newRole[permissions]", {
      event: { guild_id: "400", role: role("new", 255) },
      old: role("old", 0),
    })
    expect(out).toBe('old new #0000ff ["Administrator"]')
    expect(exec("$newRole[name]", { event: { guild_id: "400", role_id: "500" }, old: role("gone", 0) })).toBe("gone")
  })

  test("member role diff, separators and missing old value", () => {
    const out = exec("$newMember[addedRoles;,] $oldMember[removedRoles;,] $oldUser[id]", {
      event: { guild_id: "400", roles: ["1", "2"], user: { id: "300" } },
      old: { guild_id: "400", roles: ["2", "3"], user: { id: "300" } },
    })
    expect(out).toBe("1 3 300")
    expect(exec("[$oldChannel[name]]", { event: { id: "200", type: 0 } })).toBe("[]")
  })

  test("$bulk without brackets falls back to the deleted ids", () => {
    expect(exec("$bulk[count] $bulk[messages;|]", { event: { ids: ["1", "2"] } })).toBe("2 1|2")
  })

  test("entitlement getters and interaction checks", () => {
    const ent = { id: "9", sku_id: "s", type: 8, guild_id: "400", ends_at: null, deleted: false }
    expect(exec("$entitlementType $entitlementIsActive $entitlementIsGuildSubscription", { event: ent })).toBe(
      "ApplicationSubscription true true",
    )
    expect(exec("$hasEntitlement[s] $hasAllEntitlements[9;x]", { interaction: { entitlements: [ent] } })).toBe(
      "true false",
    )
  })
})

describe("bot", () => {
  test("application info and status", async () => {
    const { discord } = await start([
      { name: "a", code: "$botOwnerID $botTags[,] $botTeamName $botID $shardCount $shardID" },
      { name: "s", code: "$setStatus[DND;Watching;you]ok" },
    ])
    discord.routes.set("GET /applications/@me", { id: "1", owner: { id: "300" }, tags: ["x", "y"], team: null })
    expect((await reply(discord, "!a"))?.content).toBe("300 x,y  1 1 0")
    expect((await reply(discord, "!s"))?.content).toBe("ok")
    await waitFor(() => discord.received.some((p) => p.op === 3))
    expect(discord.received.find((p) => p.op === 3)?.d).toMatchObject({
      status: "dnd",
      activities: [{ name: "you", type: 3 }],
    })
  })

  test("$botInvite builds permission bits", async () => {
    const { discord } = await start([{ name: "i", code: "$botInvite[SendMessages;ViewChannel]" }])
    discord.routes.set("GET /applications/@me", { id: "1" })
    expect((await reply(discord, "!i"))?.content).toBe(
      "https://discord.com/oauth2/authorize?client_id=1&scope=bot&permissions=3072",
    )
  })
})

describe("cooldown", () => {
  test("member cooldown is scoped to the command and can be cleared", async () => {
    const { discord } = await start([
      { name: "m", code: "$memberCooldown[400;$authorID;1h;wait $deleteMemberCooldown[400;$authorID]]go" },
      { name: "t", code: "$getMemberCooldownTime[400;300] $getUserCooldownTime[300]" },
    ])
    expect((await reply(discord, "!m"))?.content).toBe("go")
    expect((await reply(discord, "!m"))?.content).toBe("wait ")
    expect((await reply(discord, "!t"))?.content).toBe("0 0")
    expect((await reply(discord, "!m"))?.content).toBe("go")
  })
})
