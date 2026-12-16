import { start } from "./h"
const cases: [string, string][] = [
  ["a1", "[$applicationCommandCount] [$lastError]"],
  ["a2", "[$applicationCommandID[ping]] [$lastError]"],
  ["a3", "[$deleteGlobalApplicationCommands] [$lastError]"],
  ["a4", "[$setBotName[x]] [$lastError]"],
  ["a5", "[$setBotTags[x]] [$lastError]"],
  ["a6", "[$setBotAvatar[https://example.com/a.png]] [$lastError]"],
  ["a7", "[$entitlementConsume[610000000000000001]] [$lastError]"],
  ["a8", "[$createScheduledEvent[$guildID;Meetup;;External;1798455600000;1798459200000;Park]] [$lastError]"],
  ["a9", "[$findApplicationEmoji[pog]] [$lastError]"],
  ["b1", "[$webhookCreate[$channelID;Logger]] [$lastError]"],
  ["b2", "[$pruneMembers[$guildID;7]] [$lastError]"],
  ["b3", "[$addRole[$guildID;Mods]] [$lastError]"],
  ["b4", "[$emojiAuthorID[1100000000000000001]] [$lastError]"],
  ["b5", "[$stickerOwnerID[749054660769218631]] [$lastError]"],
]
const p = await start(cases.map(([name, code]) => ({ name, code })), { allowUnsafe: true }, {
  channels: [{ id: "200", type: 0, guild_id: "400", name: "general" }],
  emojis: [{ id: "1100000000000000001", name: "pog", animated: false }],
  stickers: [{ id: "749054660769218631", name: "wave", format_type: 1, guild_id: "400" }],
})
for (const [n] of cases) console.log(n, JSON.stringify((await p.say("!" + n))?.content), p.errors.splice(0).map(String))
p.end()
