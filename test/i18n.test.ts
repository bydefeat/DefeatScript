import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadLocales } from "@/discord"
import { reply, start, waitFor } from "@/test/harness"

const locales = {
  en: {
    hello: "Hello {name}",
    shop: { title: "Shop", items: { one: "{count} item", other: "{count} items" } },
    onlyEnglish: "fallback",
  },
  vi: { hello: "Xin chào {name}", shop: { title: "Cửa hàng", items: { other: "{count} món" } } },
}

const bot = (code: string, options = {}) => start([{ name: "t", code }], { locales, ...options })

test("$t looks up nested keys and fills named vars", async () => {
  const { discord } = await bot("$t[hello;name=Vani] | $t[shop.title] | $t[hello;name=a=b]")
  expect((await reply(discord, "!t"))?.content).toBe("Hello Vani | Shop | Hello a=b")
})

test("$t picks the plural form from count", async () => {
  const { discord } = await bot("$t[shop.items;count=1] / $t[shop.items;count=3] / $t[shop.items]")
  expect((await reply(discord, "!t"))?.content).toBe("1 item / 3 items / {count} items")
})

test("a missing key returns the key, a key missing in the language falls back to the default", async () => {
  const { discord } = await bot("$setGuildLanguage[vi]$t[nope.key] $t[onlyEnglish] $t[hello;name=A]")
  expect((await reply(discord, "!t"))?.content).toBe("nope.key fallback Xin chào A")
})

test("the guild language overrides the default and can be reset", async () => {
  const { discord } = await bot("$guildLanguage $setGuildLanguage[vi-VN]$guildLanguage $t[shop.title]")
  expect((await reply(discord, "!t"))?.content).toBe("en vi Cửa hàng")
  const second = await bot("$setGuildLanguage[vi]$setGuildLanguage[]$guildLanguage $languages[,]")
  expect((await reply(second.discord, "!t"))?.content).toBe("en en,vi")
})

test("$setGuildLanguage refuses a language that is not loaded", async () => {
  const { discord, errors } = await bot("$setGuildLanguage[fr]")
  discord.message("!t")
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain('no locale "fr" is loaded')
})

test("the guild's preferred locale and defaultLocale are used without an override", async () => {
  const { discord, client } = await bot("$t[shop.title]")
  discord.dispatch("GUILD_CREATE", {
    id: "400",
    name: "G",
    preferred_locale: "vi",
    roles: [],
    members: [],
    channels: [],
  })
  await waitFor(() => client.cache.guilds.size === 1)
  expect((await reply(discord, "!t"))?.content).toBe("Cửa hàng")
  const other = await bot("$t[shop.title]", { defaultLocale: "vi" })
  expect((await reply(other.discord, "!t"))?.content).toBe("Cửa hàng")
})

test("an interaction uses the user's locale unless the guild has a language", async () => {
  const { discord } = await start(
    [{ type: "interactionCreate", name: "v", code: "$t[shop.title] $setGuildLanguage[en]$t[shop.title]" }],
    { locales },
  )
  discord.routes.set("POST /interactions/9/tok/callback", null)
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type: 3,
    locale: "vi",
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300" } },
    data: { custom_id: "v", component_type: 2 },
  })
  await waitFor(() => discord.requests.some((r) => r.path.startsWith("/interactions/")))
  const body = discord.requests.find((r) => r.path.startsWith("/interactions/"))?.body as { data: { content: string } }
  expect(body.data.content).toBe("Cửa hàng Shop")
})

test("guild languages are kept apart under sandbox", async () => {
  const { discord, client } = await bot("$setGuildLanguage[vi]", { sandbox: true })
  await reply(discord, "!t").catch(() => {})
  expect(await client.baseStore.list("")).toEqual([[expect.stringContaining("lang:400"), "vi"]])
  expect(await client.baseStore.get("lang:400")).toBeUndefined()
})

test("locale files named with an underscore match Discord's locales and pick plural forms", async () => {
  const underscored = {
    en_US: { items: { one: "{count} item", other: "{count} items" } },
    xx_YY_ZZ_99: { n: { other: "{count}" } },
  }
  const { discord } = await start(
    [{ name: "t", code: "$t[items;count=1] $t[items;count=2] $setGuildLanguage[xx_YY_ZZ_99]$t[n;count=1]" }],
    {
      locales: underscored,
      defaultLocale: "en-US",
    },
  )
  expect((await reply(discord, "!t"))?.content).toBe("1 item 2 items 1")
})

test("locales load from a folder of JSON files", () => {
  const dir = mkdtempSync(join(tmpdir(), "defeat-locales-"))
  writeFileSync(join(dir, "en.json"), '{"a":{"b":"c"}}')
  writeFileSync(join(dir, "notes.txt"), "x")
  expect(loadLocales(dir)).toEqual({ en: { a: { b: "c" } } })
  writeFileSync(join(dir, "vi.json"), "{")
  expect(() => loadLocales(dir)).toThrow("vi.json")
})
