import type { APIEmoji } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, type MaybePromise, then, type Value } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { auditReason, contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { count, dataURI, emojiText, eventField, list, messageTarget, ok, reactionKey } from "@/discord/shared/message"
import { CDN, plain, snowflakeTime } from "@/discord/views"

type Emoji = APIEmoji & { guild_id?: string }

const appCache = new WeakMap<DefeatClient, Emoji[]>()
const appId = (client: DefeatClient) => {
  if (!client.user) throw new DefeatError("The bot is not logged in yet")
  return client.user.id
}

const appEmojis = (client: DefeatClient, force = false): MaybePromise<Emoji[]> => {
  const cached = appCache.get(client)
  if (cached && !force) return cached
  return client.rest.request<{ items: Emoji[] }>("GET", `/applications/${appId(client)}/emojis`).then((r) => {
    appCache.set(client, r.items)
    return r.items
  })
}

const guildEmojis = (client: DefeatClient): Emoji[] =>
  [...client.cache.guilds.values()].flatMap((g) => (g.emojis ?? []).map((e) => ({ ...e, guild_id: g.id })))

const emojiId = (text: string) => text.match(/(\d{16,23})>?$/)?.[1]

const findEmoji = (ctx: Ctx, fn: string, input?: string): MaybePromise<Emoji> => {
  const { client } = discord(ctx)
  if (!input) {
    const e = eventField(ctx, "emoji") ?? discord(ctx).event
    if (e && typeof e === "object" && "name" in e && ("require_colons" in e || "roles" in e || "animated" in e))
      return e as Emoji
    throw new DefeatError(`${fn} needs an emoji, pass an emoji ID`)
  }
  const id = emojiId(input)
  if (!id) return { id: null, name: input }
  const cached = guildEmojis(client).find((e) => e.id === id)
  if (cached) return cached
  return then(appEmojis(client), (items) => {
    const found = items.find((e) => e.id === id)
    if (!found) throw new DefeatError(`${fn}: emoji ${input} not found`)
    return found
  })
}

const url = (e: Emoji) => (e.id ? `${CDN}/emojis/${e.id}.${e.animated ? "gif" : "png"}` : null)
const identifier = (e: Emoji) =>
  e.id ? `${e.animated ? "a:" : ""}${e.name}:${e.id}` : encodeURIComponent(e.name ?? "")

const author = (ctx: Ctx, e: Emoji): MaybePromise<Value | undefined> => {
  if (e.user || !e.guild_id || !e.id) return e.user?.id
  return discord(ctx)
    .client.rest.request<Emoji>("GET", `/guilds/${e.guild_id}/emojis/${e.id}`)
    .then(
      (x) => x.user?.id,
      () => undefined,
    )
}

const getter = (name: string, get: (e: Emoji, ctx: Ctx) => MaybePromise<Value | undefined>) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional()],
    run: (ctx, input) => then(findEmoji(ctx, name, input), (e) => get(e, ctx)),
  })

const random = <T>(items: T[]) => items[Math.floor(Math.random() * items.length)]

const appProps: Record<string, (e: Emoji) => Value | undefined> = {
  authorID: (e) => e.user?.id,
  name: (e) => e.name,
  id: (e) => e.id,
  identifier,
  requiresColons: (e) => e.require_colons ?? true,
  managed: (e) => e.managed ?? false,
  timestamp: (e) => (e.id ? snowflakeTime(e.id) : null),
  animated: (e) => e.animated ?? false,
  url: (e) => url(e),
  format: (e) => emojiText(e),
}

export default defineModule({
  name: "emoji",
  functions: [
    getter("$emoji", (e) => emojiText(e)),
    getter("$emojiAnimated", (e) => e.animated ?? false),
    getter("$emojiAuthorID", (e, ctx) => author(ctx, e)),
    getter("$emojiCreatedAt", (e) => (e.id ? snowflakeTime(e.id) : null)),
    getter("$emojiGuildID", (e) => e.guild_id),
    getter("$emojiIdentifier", identifier),
    getter("$emojiName", (e) => e.name),
    getter("$emojiRawData", (e) => plain(e)),
    getter("$emojiRequiresColons", (e) => e.require_colons),
    getter("$emojiURL", url),
    defineFunction({
      name: "$emojiRoles",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional()],
      run: (ctx, input, sep) => then(findEmoji(ctx, "$emojiRoles", input), (e) => list(e.roles ?? [], sep)),
    }),
    defineFunction({
      name: "$emojiID",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, name) => {
        if (!name) return then(findEmoji(ctx, "$emojiID"), (e) => e.id)
        const { client } = discord(ctx)
        const found = guildEmojis(client).find((e) => e.name === name)
        if (found) return found.id
        return then(appEmojis(client), (items) => items.find((e) => e.name === name)?.id ?? undefined)
      },
    }),
    defineFunction({
      name: "$emojiCount",
      brackets: false,
      args: [arg.enum(["normal", "animated"]).optional()],
      run: (ctx, type) =>
        guildEmojis(discord(ctx).client).filter((e) => !type || !!e.animated === (type === "animated")).length,
    }),
    defineFunction({
      name: "$emojiExists",
      args: [arg.string()],
      run: (ctx, id) => {
        if (!/^\d{16,23}$/.test(id)) return false
        const { client } = discord(ctx)
        if (guildEmojis(client).some((e) => e.id === id)) return true
        return ok(client.rest.request("GET", `/applications/${appId(client)}/emojis/${id}`))
      },
    }),
    defineFunction({
      name: "$emojiIDs",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, sep) =>
        list(
          guildEmojis(discord(ctx).client).map((e) => e.id as string),
          sep,
        ),
    }),
    defineFunction({
      name: "$emojiNames",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional()],
      run: (ctx, guild, sep) => {
        const id = contextGuild(ctx, "$emojiNames", guild)
        const g = discord(ctx).client.cache.guilds.get(id)
        return list(
          (g?.emojis ?? []).map((e) => emojiText(e) as string),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$randomEmojiID",
      run: (ctx) => random(guildEmojis(discord(ctx).client))?.id ?? undefined,
    }),
    defineFunction({
      name: "$randomGuildEmojiID",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, guild) =>
        random(discord(ctx).client.cache.guilds.get(contextGuild(ctx, "$randomGuildEmojiID", guild))?.emojis ?? [])
          ?.id ?? undefined,
    }),
    defineFunction({
      name: "$randomApplicationEmojiID",
      run: (ctx) => then(appEmojis(discord(ctx).client), (items) => random(items)?.id ?? undefined),
    }),
    defineFunction({
      name: "$fetchApplicationEmojis",
      run: async (ctx) => {
        await appEmojis(discord(ctx).client, true)
      },
    }),
    defineFunction({
      name: "$getApplicationEmojis",
      brackets: false,
      args: [arg.enum(Object.keys(appProps)).optional(), arg.string().optional()],
      run: (ctx, prop, sep) =>
        then(appEmojis(discord(ctx).client), (items) =>
          prop
            ? list(
                items.map((e) => appProps[prop]?.(e) ?? null),
                sep,
              )
            : plain(items),
        ),
    }),
    defineFunction({
      name: "$addApplicationEmoji",
      args: [arg.string(), arg.string(), arg.bool().optional()],
      run: async (ctx, name, src, returnId) => {
        const { client } = discord(ctx)
        const e = await client.rest
          .request<Emoji>("POST", `/applications/${appId(client)}/emojis`, { name, image: await dataURI(ctx, src) })
          .catch(failed(undefined))
        if (e) appCache.get(client)?.push(e)
        return returnId !== false ? (e?.id ?? undefined) : undefined
      },
    }),
    defineFunction({
      name: "$addEmoji",
      args: [arg.string(), arg.string(), arg.string(), arg.bool().optional(), arg.string().optional().rest()],
      run: async (ctx, guild, name, src, returnId, roles) => {
        const e = await discord(ctx)
          .client.rest.request<Emoji>(
            "POST",
            `/guilds/${contextGuild(ctx, "$addEmoji", guild)}/emojis`,
            {
              name,
              image: await dataURI(ctx, src),
              roles: roles.some(Boolean) ? roles.filter(Boolean) : undefined,
            },
            auditReason(undefined, ctx),
          )
          .catch(failed(undefined))
        return returnId ? (e?.id ?? undefined) : undefined
      },
    }),
    defineFunction({
      name: "$editEmoji",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional().rest(),
      ],
      run: (ctx, guild, emoji, name, reason, roles) =>
        ok(
          discord(ctx).client.rest.request(
            "PATCH",
            `/guilds/${contextGuild(ctx, "$editEmoji", guild)}/emojis/${emojiId(emoji) ?? emoji}`,
            { name: name || undefined, roles: roles.some(Boolean) ? roles.filter(Boolean) : undefined },
            auditReason(reason, ctx),
          ),
        ),
    }),
    defineFunction({
      name: "$editApplicationEmoji",
      args: [arg.string(), arg.string()],
      run: (ctx, emoji, name) => {
        const { client } = discord(ctx)
        appCache.delete(client)
        return ok(
          client.rest.request("PATCH", `/applications/${appId(client)}/emojis/${emojiId(emoji) ?? emoji}`, { name }),
        )
      },
    }),
    defineFunction({
      name: "$deleteEmojis",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, guild, emojis) =>
        count(emojis, (e) =>
          discord(ctx).client.rest.request(
            "DELETE",
            `/guilds/${contextGuild(ctx, "$deleteEmojis", guild)}/emojis/${emojiId(e) ?? e}`,
            undefined,
            auditReason(undefined, ctx),
          ),
        ),
    }),
    defineFunction({
      name: "$deleteApplicationEmojis",
      args: [arg.string().rest()],
      run: (ctx, emojis) => {
        const { client } = discord(ctx)
        appCache.delete(client)
        return count(emojis, (e) =>
          client.rest.request("DELETE", `/applications/${appId(client)}/emojis/${emojiId(e) ?? e}`),
        )
      },
    }),
    defineFunction({
      name: "$deleteEmojiMessageReactions",
      args: [arg.string(), arg.string(), arg.string().rest()],
      run: (ctx, c, m, emojis) => {
        const [channel, id] = messageTarget(ctx, "$deleteEmojiMessageReactions", c, m)
        return count(emojis, (e) =>
          discord(ctx).client.rest.request("DELETE", `/channels/${channel}/messages/${id}/reactions/${reactionKey(e)}`),
        )
      },
    }),
  ],
})
