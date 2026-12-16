import { start, waitFor } from "./h"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const member = (id: string, roles: string[] = [], nick?: string, username = "vani") => ({ user: { id, username }, roles, nick: nick ?? null, joined_at: "2024-03-01T12:00:00.000Z" })
const { discord, say, end, errors } = await start([
  { type: "guildMemberUpdate", code: "$useChannel[200]<@$authorID> is now $newMember[nickname] (was $oldMember[nickname])\nAdded: $newMember[addedRoles;, ]\nRemoved: $newMember[removedRoles;, ]" },
  { type: "guildMemberAvailable", code: "$useChannel[200]Now caching <@$newMember[id]>, roles: $newMember[roles;, ]" },
  { type: "messageUpdate", code: "<@$authorID> edited: $oldMessage[content] -> $newMessage[content]" },
  { type: "messageDelete", code: "$useChannel[200]Deleted in <#$channelID>: $if[$charCount[$oldMessage[content]]==0;(not cached);$oldMessage[content]]" },
], {}, { members: [member("300", ["1180000000000000002"], "Vani")], channels: [{ id: "200", type: 0, guild_id: "400", name: "general" }] })
const n = discord.posts.length
discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("300", ["1180000000000000003"], "Vani the Great") })
await waitFor(() => discord.posts.length > n)
await sleep(50)
const n2 = discord.posts.length
discord.dispatch("GUILD_MEMBER_UPDATE", { guild_id: "400", ...member("301", ["1180000000000000003"], "An", "an") })
await waitFor(() => discord.posts.length > n2 + 1, 2000).catch(() => {})
await sleep(50)
const n3 = discord.posts.length
discord.dispatch("MESSAGE_CREATE", { id: "500", channel_id: "200", guild_id: "400", content: "hello wrold", author: { id: "300", username: "vani" } })
await sleep(30)
discord.dispatch("MESSAGE_UPDATE", { id: "500", channel_id: "200", guild_id: "400", content: "hello world", author: { id: "300", username: "vani" } })
await waitFor(() => discord.posts.length > n3)
await sleep(30)
discord.dispatch("MESSAGE_DELETE", { id: "500", channel_id: "200", guild_id: "400" })
discord.dispatch("MESSAGE_DELETE", { id: "999", channel_id: "200", guild_id: "400" })
await sleep(300)
for (const p of discord.posts) console.log(JSON.stringify(p.body.content))
console.log(errors)
end()
