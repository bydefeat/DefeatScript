import { type APIChannel, type APIEmoji, ChannelFlags, ChannelType } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule, type Value } from "@/core"
import { contextChannel, contextGuild, contextUser, discord } from "@/discord/data"
import {
  emojiString,
  flagNames,
  type Guild,
  ID,
  join,
  loaded,
  loadGuild,
  type Member,
  memberProps,
} from "@/discord/modules/member/shared"
import { roleProps } from "@/discord/modules/role"
import { knownUsers } from "@/discord/modules/user"
import { snowflakeTime } from "@/discord/views"

type Channel = APIChannel & Record<string, unknown> & { guild_id?: string }
type Method = "startsWith" | "endsWith" | "includes"

const METHODS = ["startsWith", "endsWith", "includes"] as const

const matches = (method: Method | undefined, query: string, ...fields: (string | null | undefined)[]) =>
  fields.some((f) => f?.[method ?? "includes"](query))

const guildChannels = async (ctx: Ctx, g: string): Promise<Channel[]> => {
  const cached = [...discord(ctx).client.cache.channels.values()].filter((c) => c.guild_id === g)
  return (
    cached.length ? cached : await discord(ctx).client.rest.request<APIChannel[]>("GET", `/guilds/${g}/channels`)
  ) as Channel[]
}

const guildEmojis = async (ctx: Ctx, g: string) =>
  discord(ctx).client.cache.guilds.get(g)?.emojis ??
  (await discord(ctx).client.rest.request<APIEmoji[]>("GET", `/guilds/${g}/emojis`))

const appEmojis = async (ctx: Ctx) => {
  const { client } = discord(ctx)
  return (
    await client.rest
      .request<{ items: APIEmoji[] }>("GET", `/applications/${client.user?.id}/emojis`)
      .catch(() => ({ items: [] }))
  ).items
}

const findEmoji = (emojis: APIEmoji[], query: string, name = query.toLowerCase()) =>
  emojis.find((e) => e.id === query || e.name?.toLowerCase() === name || emojiString(e) === query)?.id ?? null

const channelProps: Record<string, (c: Channel, guild: Guild | undefined, sep?: string) => Value | undefined> = {
  id: (c) => c.id,
  name: (c) => c.name ?? null,
  type: (c) => ChannelType[c.type] ?? null,
  topic: (c) => (c.topic as string | undefined) ?? null,
  bitrate: (c) => (c.bitrate as number | undefined) ?? null,
  members: (c, guild, sep) =>
    join(
      guild?.voice_states?.filter((v) => v.channel_id === c.id).map((v) => v.user_id),
      sep,
    ) ?? null,
  timestamp: (c) => snowflakeTime(c.id),
  url: (c) => `https://discord.com/channels/${c.guild_id ?? "@me"}/${c.id}`,
  nsfw: (c) => (c.nsfw as boolean | undefined) ?? null,
  flags: (c, _, sep) => join(flagNames(ChannelFlags, c.flags), sep),
  parentID: (c) => (c.parent_id as string | undefined) ?? null,
  position: (c) => (c.position as number | undefined) ?? null,
  rawPosition: (c) => (c.position as number | undefined) ?? null,
  slowmode: (c) => (c.rate_limit_per_user as number | undefined) ?? null,
  appliedTags: (c, _, sep) => join(c.applied_tags as string[] | undefined, sep) ?? null,
  availableTags: (c, _, sep) =>
    join(
      (c.available_tags as { name: string }[] | undefined)?.map((t) => t.name),
      sep,
    ) ?? null,
  archived: (c) => (c.thread_metadata as { archived?: boolean } | undefined)?.archived ?? null,
  locked: (c) => (c.thread_metadata as { locked?: boolean } | undefined)?.locked ?? null,
  deletable: () => null,
  manageable: () => null,
  lastMessageID: (c) => (c.last_message_id as string | undefined) ?? null,
  lastPinTimestamp: (c) => Date.parse((c.last_pin_timestamp as string | undefined) ?? "") || null,
}

const searchMembers = (ctx: Ctx, g: string, query: string, limit: number) =>
  discord(ctx)
    .client.rest.request<Member[]>(
      "GET",
      `/guilds/${g}/members/search?${new URLSearchParams({ query, limit: String(limit) })}`,
    )
    .catch(() => undefined)

export default defineModule({
  name: "lookup",
  functions: [
    defineFunction({
      name: "$findUser",
      args: [arg.string(), arg.bool().optional()],
      run: async (ctx, query, author) => {
        const { client } = discord(ctx)
        const id = query.replace(/[<>@!]/g, "")
        if (ID.test(id) && (await client.fetchUser(id).catch(() => undefined))) return id
        const q = query.toLowerCase()
        const found = [...knownUsers(client).values()].find((u) => u.id === id || u.username.toLowerCase() === q)
        return found?.id ?? (author ? contextUser(ctx, "$findUser") : null)
      },
    }),
    defineFunction({
      name: "$findMember",
      args: [arg.string(), arg.string(), arg.bool().optional()],
      run: async (ctx, g, query, author) => {
        const guild = contextGuild(ctx, "$findMember", g)
        const id = query.replace(/[\\<>@!]/g, "").trim()
        if (
          ID.test(id) &&
          (await discord(ctx)
            .client.fetchMember(guild, id)
            .catch(() => undefined))
        )
          return id
        const found = await searchMembers(ctx, guild, query.toLowerCase(), 1)
        return found?.[0]?.user.id ?? (author ? contextUser(ctx, "$findMember") : null)
      },
    }),
    defineFunction({
      name: "$findMembers",
      args: [
        arg.string(),
        arg.string(),
        arg.number().optional(),
        arg.enum(Object.keys(memberProps)).optional(),
        arg.string().optional(),
      ],
      run: async (ctx, g, query, limit, prop, sep) => {
        const guild = await loadGuild(ctx, "$findMembers", g)
        const found = await searchMembers(ctx, guild.id, query, limit ?? 10)
        if (!found) return undefined
        const get = memberProps[prop ?? "id"]
        const client = discord(ctx).client
        return join(await Promise.all(found.map((m) => get?.(loaded(client, guild, m)))), sep)
      },
    }),
    defineFunction({
      name: "$findRole",
      args: [arg.string(), arg.string()],
      run: async (ctx, g, query) => {
        const id = query.replace(/[@<>&]/g, "")
        const q = query.toLowerCase()
        const { roles } = await loadGuild(ctx, "$findRole", g)
        return roles.find((r) => r.id === id || r.name.toLowerCase() === q)?.id ?? null
      },
    }),
    defineFunction({
      name: "$findRoles",
      args: [
        arg.string(),
        arg.string(),
        arg.number().optional(),
        arg.enum(Object.keys(roleProps)).optional(),
        arg.string().optional(),
        arg.enum(METHODS).optional(),
      ],
      run: async (ctx, g, query, limit, prop, sep, method) => {
        const q = query.replace(/[@<>&]/g, "")
        const guild = await loadGuild(ctx, "$findRoles", g)
        const found = guild.roles.filter((r) => matches(method as Method, q, r.id, r.name)).slice(0, limit || 10)
        const get = roleProps[prop || "id"]
        const client = discord(ctx).client
        return join(await Promise.all(found.map((role) => get?.({ client, guild, role }, sep))), sep)
      },
    }),
    defineFunction({
      name: "$findChannel",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, query, current) => {
        const id = query.replace(/[<>#]/g, "")
        const q = query.toLowerCase()
        const channels = [...discord(ctx).client.cache.channels.values()] as Channel[]
        const found = channels.find((c) => c.id === id || c.name?.toLowerCase() === q)
        return found?.id ?? (current ? contextChannel(ctx, "$findChannel") : null)
      },
    }),
    defineFunction({
      name: "$findGuildChannel",
      args: [arg.string(), arg.string(), arg.bool().optional()],
      run: async (ctx, g, query, current) => {
        const id = query.replace(/[<>#]/g, "")
        const q = query.toLowerCase()
        const channels = await guildChannels(ctx, contextGuild(ctx, "$findGuildChannel", g))
        const found = channels.find((c) => c.id === id || c.name?.toLowerCase() === q)
        return found?.id ?? (current ? contextChannel(ctx, "$findGuildChannel") : null)
      },
    }),
    defineFunction({
      name: "$findChannels",
      args: [
        arg.string(),
        arg.string(),
        arg.number().optional(),
        arg.enum(Object.keys(channelProps)).optional(),
        arg.string().optional(),
        arg.enum(METHODS).optional(),
      ],
      run: async (ctx, g, query, limit, prop, sep, method) => {
        const q = query.replace(/[<>#]/g, "")
        const id = contextGuild(ctx, "$findChannels", g)
        const guild = discord(ctx).client.cache.guilds.get(id) as Guild | undefined
        const found = (await guildChannels(ctx, id))
          .filter((c) => matches(method as Method, q, c.id, c.name))
          .slice(0, limit || 10)
        return join(
          found.map((c) => channelProps[prop || "id"]?.(c, guild, sep)),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$findGuild",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, query, current) => {
        const found = [...discord(ctx).client.cache.guilds.values()].find((g) => g.id === query || g.name === query)
        return found?.id ?? (current ? contextGuild(ctx, "$findGuild") : null)
      },
    }),
    defineFunction({
      name: "$findGuildEmoji",
      args: [arg.string(), arg.string()],
      run: async (ctx, g, query) => findEmoji(await guildEmojis(ctx, contextGuild(ctx, "$findGuildEmoji", g)), query),
    }),
    defineFunction({
      name: "$findApplicationEmoji",
      args: [arg.string()],
      run: async (ctx, query) => findEmoji(await appEmojis(ctx), query),
    }),
    defineFunction({
      name: "$findEmoji",
      args: [arg.string()],
      run: async (ctx, query) => {
        const name = query.match(/^<a?:(\w+):\d+>$/)?.[1]?.toLowerCase() ?? query.toLowerCase()
        const cached = [...discord(ctx).client.cache.guilds.values()].flatMap((g) => g.emojis ?? [])
        return findEmoji(cached, query, name) ?? findEmoji(await appEmojis(ctx), query, name)
      },
    }),
  ],
})
