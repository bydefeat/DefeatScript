import { start } from "./h"
const { say, end, errors } = await start([
  { name: "a", code: "Online: $commandNames[messageCreate]" },
  { name: "b", code: "$commandNames[messageCreate]" },
])
console.log(JSON.stringify(await say("!a")), JSON.stringify(await say("!b")), errors)
end()
