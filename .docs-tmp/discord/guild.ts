import { start } from "./h"
const p = await start([
  { name: "leave", code: "$onlyIf[$authorID == 300;Owner only.]Left: $leaveGuild[$message[0]]" },
  { name: "old", code: "Left: $guildLeave[$message[0]]" },
  { name: "bad", code: "Left: $leaveGuild[$message[0]] ($lastError)" },
], {}, {})
p.discord.routes.set("DELETE /users/@me/guilds/1190000000000000000", null)
p.discord.routes.set("DELETE /users/@me/guilds/1190000000000000001", null)
for (const m of ["!leave 1190000000000000000", "!old 1190000000000000001", "!bad 1190000000000000002"]) console.log(m, JSON.stringify((await p.say(m))?.content), p.errors.map(String))
p.end()
try {
  const q = await start([{ name: "d", code: "Deleted: $deleteGuild[$message[0]]" }], { sandbox: true })
  q.end()
} catch (e) { console.log("sandbox:", String(e)) }
