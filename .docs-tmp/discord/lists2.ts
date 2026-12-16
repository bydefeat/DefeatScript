import { start, waitFor } from "./h"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const roles = [
  { id: "400", name: "@everyone", permissions: "1024", position: 0, flags: 0 },
  { id: "1180000000000000001", name: "Admin", permissions: "8", position: 4, flags: 0 },
  { id: "1180000000000000002", name: "Moderator", permissions: "1099511635974", position: 3, flags: 0 },
  { id: "1180000000000000003", name: "Member", permissions: "0", position: 1, flags: 0 },
  { id: "1180000000000000004", name: "Server Booster", permissions: "0", position: 1, managed: true, tags: { premium_subscriber: null }, flags: 0 },
]
const author = { id: "300", username: "vani", public_flags: 4194304 }
const guild = {
  roles,
  channels: [{ id: "200", type: 0, guild_id: "400", name: "general" }],
  members: [{ user: author, roles: ["1180000000000000002"], flags: 1, joined_at: "2024-03-01T12:00:00.000Z" }],
  presences: [{ user: { id: "300" }, status: "online", client_status: { desktop: "online", mobile: "online" }, activities: [
    { name: "Custom Status", type: 4, state: "coding", created_at: 1 },
    { name: "Minecraft", type: 0, created_at: 2 },
    { name: "Spotify", type: 2, created_at: 3 },
  ] }],
}
const cmds = [
  { name: "help", code: "Commands: $commandNames[messageCreate]\nTotal: $commandCount[messageCreate] prefix, $commandCount all" },
  { name: "say", code: "x" }, { name: "info", code: "x" }, { name: "whoami", code: "x" }, { name: "plain", code: "x" },
  { type: "guildMemberAdd", code: "x" }, { type: "interactionCreate", code: "x" },
]

const run = async (code: string, msg: string, routes: Record<string, unknown> = {}) => {
  const s = await start([{ name: msg.slice(1).split(" ")[0]!, code }], {}, guild)
  s.discord.routes.set("GET /guilds/400/members/300", guild.members[0]);
  for (const [k, v] of Object.entries(routes)) s.discord.routes.set(k, v)
  const before = s.discord.posts.length
  s.discord.dispatch("MESSAGE_CREATE", { id: "100", channel_id: "200", guild_id: "400", content: msg, author, member: { roles: ["1180000000000000002"], flags: 1 } })
  await waitFor(() => s.discord.posts.length > before, 3000).catch(() => {})
  console.log(msg, JSON.stringify(s.discord.posts[before]?.body.content), s.errors.map(String))
  s.end()
}
await run("$memberActivity[$guildID;$authorID]", "!activity")
await run("Activity types: $memberActivity[$guildID;$authorID;type; | ]", "!nowplaying")
await run("$memberPerms[$guildID;$authorID]", "!perms")
await run("$memberFlags[$guildID;$authorID]", "!flags")
await run("Online on: $platform", "!platform")
