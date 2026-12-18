import { arg, type Ctx, DefeatError, defineFunction, defineModule, type MaybePromise, then } from "@/core"
import { contextGuild, discord, eventGuild } from "@/discord/data"
import { matchLocale, translate } from "@/discord/locales"
import { list } from "@/discord/views"

const KEY = (guild: string) => `lang:${guild}`

const stored = (ctx: Ctx, guild: string | undefined): MaybePromise<string | undefined> =>
  guild ? then(discord(ctx).client.store.get(KEY(guild)), (v) => (typeof v === "string" ? v : undefined)) : undefined

const languages = (ctx: Ctx, id?: string): MaybePromise<string[]> => {
  const { client, interaction } = discord(ctx)
  const guild = id ? contextGuild(ctx, "$guildLanguage", id) : eventGuild(ctx)
  const i = id ? undefined : (interaction as { locale?: string; guild_locale?: string } | undefined)
  return then(stored(ctx, guild), (own) =>
    [
      own,
      i?.locale,
      i?.guild_locale,
      guild ? client.cache.guilds.get(guild)?.preferred_locale : undefined,
      client.options.defaultLocale ?? "en",
    ]
      .map((l) => matchLocale(client.locales, l))
      .filter((l, n, all): l is string => !!l && all.indexOf(l) === n),
  )
}

const parseVars = (vars: string[] = []) =>
  Object.fromEntries(
    vars.map((v) => {
      const at = v.indexOf("=")
      if (at < 1) throw new DefeatError(`$t: expected name=value, got "${v}"`)
      return [v.slice(0, at).trim(), v.slice(at + 1)]
    }),
  )

export default defineModule({
  name: "i18n",
  functions: [
    defineFunction({
      name: "$t",
      args: [arg.string(), arg.string().rest().optional()],
      run: (ctx, key, vars) => {
        const values = parseVars(vars)
        return then(languages(ctx), (langs) => translate(discord(ctx).client.locales, langs, key, values) ?? key)
      },
    }),
    defineFunction({
      name: "$setGuildLanguage",
      args: [arg.string().optional(), arg.string().optional()],
      run: (ctx, lang, id) => {
        const guild = contextGuild(ctx, "$setGuildLanguage", id)
        const store = discord(ctx).client.store
        if (!lang) return then(store.delete(KEY(guild)), () => undefined)
        const found = matchLocale(discord(ctx).client.locales, lang)
        if (!found) throw new DefeatError(`$setGuildLanguage: no locale "${lang}" is loaded`)
        return store.set(KEY(guild), found)
      },
    }),
    defineFunction({
      name: "$guildLanguage",
      args: [arg.string().optional()],
      run: (ctx, id) => then(languages(ctx, id), (langs) => langs[0] ?? null),
    }),
    defineFunction({
      name: "$languages",
      args: [arg.string().optional()],
      run: (ctx, sep) => list(Object.keys(discord(ctx).client.locales), sep),
    }),
  ],
})
