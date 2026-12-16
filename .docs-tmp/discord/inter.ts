import { start, waitFor } from "./h"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const guild = {
  roles: [{ id: "400", name: "@everyone", permissions: "1024", position: 0 }, { id: "1180000000000000006", name: "Picker", permissions: "0", position: 1, flags: 1 }],
  members: [{ user: { id: "682590203624357891", username: "vani" }, roles: [] }, { user: { id: "700000000000000001", username: "neo", bot: true }, roles: [] }],
}
const sel = async (code: string, data: Record<string, unknown>) => {
  const s = await start([{ type: "interactionCreate", name: "menu", code }], {}, guild)
  s.discord.routes.set("POST /interactions/9/tok/callback", null)
  s.discord.dispatch("INTERACTION_CREATE", { id: "9", application_id: "1", token: "tok", type: 3, guild_id: "400", channel_id: "200", member: { user: { id: "300", username: "vani" } }, message: { id: "50", channel_id: "200" }, data: { custom_id: "menu", ...data } })
  await waitFor(() => s.discord.requests.some((r) => r.path.startsWith("/interactions/"))).catch(() => {})
  const r = s.discord.requests.find((r) => r.path.startsWith("/interactions/"))
  console.log(JSON.stringify(code), (r?.body as any)?.type, JSON.stringify((r?.body as any)?.data?.content), s.errors.map(String))
  s.end()
}
await sel("$interactionUpdate[You chose $selectMenuValues[0]]", { component_type: 3, values: ["pizza"] })
await sel("$if[$isRoleSelectMenu;Roles picked: $selectMenuValues;Not a role menu]", { component_type: 6, values: ["600", "601"] })
await sel("$if[$isStringSelectMenu;You chose $selectMenuValues[0];]", { component_type: 3, values: ["pizza"] })
await sel("First: $selectMenuValues[0]\nAll: $selectMenuValues\nCustom: $selectMenuValues[; / ]", { component_type: 3, values: ["pizza", "sushi", "tacos"] })
const p = await start([{ name: "flags", code: "Flags: $roleFlags[;1180000000000000006]" }, { name: "users", code: "Known users: $userIDs[ | ]\nDefault: $userIDs" }, { name: "winner", code: "$let[id;$randomUserID]\nThe winner is in the list: $checkContains[$userIDs;$get[id]]" }], {}, guild)
for (const m of ["!flags", "!users", "!winner"]) console.log(m, JSON.stringify((await p.say(m))?.content), p.errors.map(String))
p.end()
