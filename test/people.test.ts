import { expect, test } from "bun:test"
import { reply, start } from "@/test/harness"

const LONG = "123456789012345678"

const guild = {
  id: "400",
  name: "D",
  owner_id: "999",
  channels: [{ id: "700", name: "Voice", type: 2 }],
  roles: [
    { id: "400", name: "@everyone", position: 0, permissions: "0", color: 0 },
    {
      id: "10",
      name: "Mod",
      position: 2,
      permissions: "6",
      color: 0xff0000,
      tags: { premium_subscriber: null, bot_id: "77" },
    },
    { id: "11", name: "Member", position: 1, permissions: "0", color: 0 },
  ],
  presences: [
    {
      user: { id: "300" },
      status: "idle",
      activities: [{ type: 4, name: "Custom Status", state: "hi" }],
      client_status: { desktop: "idle" },
    },
  ],
  voice_states: [{ user_id: "300", channel_id: "700", deaf: false, mute: true, self_deaf: false, self_mute: false }],
}

const setup = async (code: string) => {
  const ctx = await start([{ name: "t", code }])
  ctx.discord.dispatch("GUILD_CREATE", guild)
  ctx.discord.routes.set("GET /guilds/400/members/300", { user: { id: "300", username: "vani" }, roles: ["11"] })
  ctx.discord.routes.set("GET /guilds/400/members/1", { user: { id: "1", username: "defeat" }, roles: ["10"] })
  await new Promise((r) => setTimeout(r, 20))
  return ctx
}

test("member getters use roles, presence and voice state", async () => {
  const { discord } = await setup(
    "$memberDisplayName $memberHighestRoleID $isBannable $isModeratable $hasPerms[;;BanMembers] $status $memberCustomStatus $isMuted $voiceID $platform $memberRoles[;;|]",
  )
  expect((await reply(discord, "!t"))?.content).toBe("vani 11 true false false idle hi true 700 desktop 11")
})

test("member actions add roles one by one, ban and report failures as false", async () => {
  const { discord } = await setup("$memberAddRoles[;;12] $ban[;9;spam;60] $kick[;8]")
  discord.routes.set("PUT /guilds/400/members/300/roles/12", null)
  discord.routes.set("PUT /guilds/400/bans/9", null)
  expect((await reply(discord, "!t"))?.content).toBe("true true false")
  // the role is added through its own route, never by writing back a role list read earlier
  expect(discord.requests.some((r) => r.method === "PATCH")).toBe(false)
  expect(discord.requests.some((r) => r.method === "PUT" && r.path === "/guilds/400/members/300/roles/12")).toBe(true)
  expect(discord.requests.find((r) => r.path === "/guilds/400/bans/9")?.reason).toBe("spam")
})

test("roles: create, getters and lookup", async () => {
  const { discord } = await setup(
    "$addRole[;New;#ff0000;;true;;;BanMembers;KickMembers] $roleColor[;10] $rolePosition[;10] $rolePerms[;10;|] $roleTags[;10] $findRole[;<@&11>] $findRoles[;M;;name;,]",
  )
  discord.routes.set("POST /guilds/400/roles", { id: "55" })
  expect((await reply(discord, "!t"))?.content).toBe(
    '55 #ff0000 2 KickMembers|BanMembers ["premiumSubscriberRole","botId"] 11 Mod,Member',
  )
  expect(discord.requests.find((r) => r.method === "POST" && r.path === "/guilds/400/roles")?.body).toEqual({
    name: "New",
    colors: { primary_color: 0xff0000 },
    hoist: true,
    mentionable: false,
    permissions: "6",
  })
})

test("users and user/member lookup", async () => {
  const { discord } = await setup(
    `$username $userTag[${LONG}] $userAvatar[${LONG}] $isBotVerified[${LONG}] $userDisplayName[${LONG}] $findUser[<@${LONG}>] $findMember[;someone] $findGuildChannel[;voice]`,
  )
  discord.routes.set(`GET /users/${LONG}`, {
    id: LONG,
    username: "neo",
    discriminator: "0",
    avatar: "a_abc",
    global_name: "Neo",
    public_flags: 65536,
  })
  discord.routes.set("GET /guilds/400/members/search", [{ user: { id: "77" }, roles: [] }])
  expect((await reply(discord, "!t"))?.content).toBe(
    `vani neo https://cdn.discordapp.com/avatars/${LONG}/a_abc.gif?size=2048 true Neo ${LONG} 77 700`,
  )
})
