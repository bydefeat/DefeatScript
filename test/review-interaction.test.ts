import { expect, test } from "bun:test"
import { where } from "@/cli/check"
import { compile, Registry, run, stdlib } from "@/core"
import { Container } from "@/discord/container"
import component from "@/discord/modules/component"
import interaction from "@/discord/modules/interaction"
import limiter from "@/discord/modules/limiter"
import { reply, start, waitFor } from "@/test/harness"

const reg = new Registry(...stdlib, component, interaction, limiter)
const exec = (code: string, data: Record<string, unknown>) => {
  const container = new Container()
  const client = { cache: { guilds: new Map() }, user: { id: "1" }, options: {}, registry: reg }
  const out = run(compile(code, reg), { data: { client, container, args: [], ...data } })
  return { out, container }
}
const dm = { id: "100", channel_id: "200", content: "", author: { id: "300" } }

test("select menus keep min_values 0", async () => {
  const { discord } = await start([{ name: "s", code: "$addActionRow$addUserSelectMenu[u;Pick;0;2]x" }])
  const body = await reply(discord, "!s")
  expect(body?.components).toEqual([
    {
      type: 1,
      components: [{ type: 5, custom_id: "u", disabled: false, placeholder: "Pick", min_values: 0, max_values: 2 }],
    },
  ])
})

test("select menus inside modal labels carry no disabled field", async () => {
  const { discord } = await start([
    {
      type: "interactionCreate",
      name: "b",
      code: "$modal[f;T]$addLabel[L;;$addStringSelectMenu[s;Pick]$addOption[A;;a]]",
    },
  ])
  discord.routes.set("POST /interactions/9/tok/callback", null)
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type: 3,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300" } },
    data: { custom_id: "b", component_type: 2 },
  })
  await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
  const body = discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body as {
    data: { components: { component: Record<string, unknown> }[] }
  }
  expect(body.data.components[0]?.component).toEqual({
    type: 3,
    custom_id: "s",
    options: [{ label: "A", value: "a", default: false }],
    placeholder: "Pick",
  })
})

test("$editButton to Premium drops label and emoji, finds buttons in containers", () => {
  const { container } = exec("$addContainer[$addActionRow$addButton[a;A;Primary;🔥]]$editButton[a;sku1;;Premium]", {
    message: dm,
  })
  const row = (container.components[0] as { components: { components: unknown[] }[] }).components[0]
  expect(row?.components).toEqual([{ type: 2, style: 6, disabled: false, sku_id: "sku1" }])
})

test("$disableComponents reaches components inside containers and sections", () => {
  const { container } = exec(
    "$addContainer[$addActionRow$addButton[a;A;Primary]$addSection[$addTextDisplay[t]$addButton[b;B;Danger]]]$disableComponents",
    { message: dm },
  )
  const box = container.components[0] as { components: Record<string, unknown>[] }
  expect((box.components[0] as { components: { disabled: boolean }[] }).components[0]?.disabled).toBe(true)
  expect(box.components[1]?.accessory).toMatchObject({ disabled: true })
  expect(box.components[1]?.components).toEqual([{ type: 10, content: "t" }])
})

test("$editMentionableSelectMenu without default values works outside a guild", () => {
  const { container } = exec("$addActionRow$addMentionableSelectMenu[m]$editMentionableSelectMenu[m;n]", {
    message: dm,
  })
  expect((container.components[0] as { components: { custom_id: string }[] }).components[0]?.custom_id).toBe("n")
})

test("$onlyForChannels works in DMs", () => {
  expect(exec("$onlyForChannels[no;200]ok", { message: dm }).out).toBe("ok")
})

test("$callFunction resolves enum arguments like the compiler does", () => {
  const i = { type: 2, authorizing_integration_owners: { "0": "400", "1": "300" } }
  expect(exec("$callFunction[authorizingIntegrationOwners;guild]", { interaction: i }).out).toBe("400")
  expect(() => exec("$callFunction[authorizingIntegrationOwners;constructor]", { interaction: i })).toThrow()
})

test("user and guild variables work in interactions", async () => {
  const { discord } = await start([
    { type: "interactionCreate", name: "v", code: "$setUserVar[x;5]$setGuildVar[g;7]$getUserVar[x] $getGuildVar[g]" },
  ])
  discord.routes.set("POST /interactions/9/tok/callback", null)
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type: 3,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300" } },
    data: { custom_id: "v", component_type: 2 },
  })
  await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
  const body = discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body as { data: { content: string } }
  expect(body.data.content).toBe("5 7")
})

test("$hasExtension sees extensions", async () => {
  const { discord } = await start([{ name: "e", code: "$hasExtension[db] $hasExtension[nope]" }], {
    extensions: [{ name: "db" }],
  })
  expect((await reply(discord, "!e"))?.content).toBe("true false")
})

test("check positions point at the quoted command code, also with escapes", () => {
  const text = 'export default [{ name: "a", code: "$sun[1] x" }, { name: "b", code: "$sun[1]" }]'
  expect(where(text, "$sun[1]", 0)).toEqual({ line: 1, col: text.lastIndexOf("$sun") + 1, exact: true })
  const escaped = 'export default { code: "hi\\n$sun[1]" }'
  expect(where(escaped, "hi\n$sun[1]", 3)).toEqual({ line: 1, col: escaped.indexOf("$sun") + 1, exact: true })
  const single = "export default { code: 'it\\'s $sun' }"
  expect(where(single, "it's $sun", 5)).toEqual({ line: 1, col: single.indexOf("$sun") + 1, exact: true })
})
