import { start } from "./h"
const p = await start([{ name: "flags", code: "$channelFlags[$message;, ]" }, { name: "t", code: "$guildSystemChannelFlags[;, ]" }], {}, {
  system_channel_flags: 5,
  channels: [{ id: "200", type: 0, guild_id: "400", name: "general" }, { id: "1300000000000000040", type: 15, guild_id: "400", name: "help", flags: 16 }],
})
for (const m of ["!flags 1300000000000000040", "!t"]) console.log(m, JSON.stringify((await p.say(m))?.content), p.errors.map(String))
p.end()
