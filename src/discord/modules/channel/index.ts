import type { APIGuildMember, APIMessage, APIWebhook } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, then } from "@/core"
import { contextChannel, contextGuild, contextUser, discord } from "@/discord/data"
import manage from "@/discord/modules/channel/manage"
import {
  ARCHIVE,
  bit,
  bits,
  CHANNEL_TYPES,
  type Ch,
  cachedChannels,
  channelOf,
  computePerms,
  emojiText,
  enumOf,
  getter,
  guildChannels,
  isId,
  isThread,
  isVoice,
  list,
  listGetter,
  maybe,
  permNames,
  permsOf,
  tagProp,
  typeName,
  voiceStates,
  webhookProp,
} from "@/discord/shared/channel"
import { plain, snowflakeTime } from "@/discord/views"

const types = enumOf("ChannelType")

const botPerms = async (ctx: Ctx, c: Ch) => {
  const { client } = discord(ctx)
  return (client.user && (await permsOf(client, c, client.user.id))) ?? 0n
}

const full = (ctx: Ctx, c: Ch) =>
  isVoice(c) && !!c.user_limit && voiceStates(discord(ctx).client, c).length >= c.user_limit

const manageable = async (ctx: Ctx, c: Ch) => {
  const need = bits(isVoice(c) ? ["ViewChannel", "ManageChannels", "Connect"] : ["ViewChannel", "ManageChannels"])
  return !!c.guild_id && ((await botPerms(ctx, c)) & need) === need
}

const random = <T>(items: T[]) => items[Math.floor(Math.random() * items.length)]

const permCheck = (name: string, any: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.enum(enumOf("PermissionFlagsBits")).rest()],
    run: async (ctx, id, target, perms) => {
      const p = await permsOf(discord(ctx).client, await channelOf(ctx, name, id), target)
      if (p === undefined) return undefined
      return any ? perms.some((n) => p & bit(n)) : perms.every((n) => p & bit(n))
    },
  })

const forumTag = (c: Ch, id: string) => {
  const tag = c.available_tags?.find((t) => t.id === id)
  if (!tag) throw new DefeatError(`Invalid forum tag "${id}"`)
  return tag
}

export default defineModule({
  name: "channel",
  functions: [
    ...manage,
    getter("$channelBitrate", (c) => c.bitrate ?? 0),
    getter("$channelCategoryID", (c) => c.parent_id ?? undefined),
    getter("$channelChildrenCount", (c, ctx) =>
      c.type === 4 ? cachedChannels(ctx).filter((x) => x.parent_id === c.id).length : undefined,
    ),
    listGetter("$channelChildrenIDs", (c, ctx) =>
      c.type === 4
        ? cachedChannels(ctx)
            .filter((x) => x.parent_id === c.id)
            .map((x) => x.id)
        : undefined,
    ),
    defineFunction({
      name: "$channelCount",
      brackets: false,
      args: [arg.enum(types).rest()],
      run: (ctx, wanted) => {
        const nums = wanted.map((t) => CHANNEL_TYPES[t])
        const all = cachedChannels(ctx)
        return (nums.length ? all.filter((c) => nums.includes(c.type)) : all).length
      },
    }),
    getter("$channelCreatedAt", (c) => snowflakeTime(c.id)),
    getter("$channelDeletable", async (c, ctx) => {
      if (!(await manageable(ctx, c))) return false
      const guild = await discord(ctx).client.fetchGuild(c.guild_id as string)
      return c.id !== guild.rules_channel_id && c.id !== guild.public_updates_channel_id
    }),
    defineFunction({
      name: "$channelExists",
      args: [arg.string()],
      run: (ctx, id) => isId(id) && discord(ctx).client.cache.channels.has(id),
    }),
    listGetter("$channelFlags", (c) => {
      const flags = c.flags ?? 0
      const values = [1, 2, 4, 16, 32, 128, 256, 512, 32768, 131072, 2097152]
      return enumOf("ChannelFlags").filter((_, i) => flags & (values[i] ?? 0))
    }),
    getter("$channelFull", (c, ctx) => full(ctx, c)),
    getter("$channelGuildID", (c) => c.guild_id),
    permCheck("$channelHasAnyPerms", true),
    permCheck("$channelHasPerms", false),
    defineFunction({
      name: "$channelID",
      brackets: false,
      args: [arg.string().rest()],
      run: (ctx, names) => {
        const name = names.join(";")
        if (!name) {
          try {
            return contextChannel(ctx, "$channelID")
          } catch {
            return undefined
          }
        }
        return cachedChannels(ctx).find((c) => c.name === name)?.id
      },
    }),
    defineFunction({
      name: "$channelIDs",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, sep) => list([...discord(ctx).client.cache.channels.keys()], sep),
    }),
    defineFunction({
      name: "$channelIsChildrenOf",
      args: [arg.string(), arg.string()],
      run: (ctx, id, category) => then(channelOf(ctx, "$channelIsChildrenOf", id), (c) => c.parent_id === category),
    }),
    getter(
      "$channelJoinable",
      async (c, ctx) =>
        isVoice(c) &&
        ((await botPerms(ctx, c)) & bits(["ViewChannel", "Connect"])) === bits(["ViewChannel", "Connect"]) &&
        (!full(ctx, c) || !!((await botPerms(ctx, c)) & bit("MoveMembers"))),
    ),
    getter("$channelManageable", (c, ctx) => manageable(ctx, c)),
    listGetter("$channelMembers", async (c, ctx) => {
      const { client } = discord(ctx)
      if (isVoice(c)) return voiceStates(client, c)
      if (isThread(c)) return getThreadMembers(ctx, c)
      if (!c.guild_id) return undefined
      const guild = await client.fetchGuild(c.guild_id)
      const members = await client.rest.request<APIGuildMember[]>("GET", `/guilds/${c.guild_id}/members?limit=1000`)
      return members.filter((m) => computePerms(guild, c, m) & bit("ViewChannel")).map((m) => m.user?.id ?? "")
    }),
    getter("$channelNSFW", (c) => c.nsfw ?? false),
    getter("$channelName", (c) => c.name ?? undefined),
    defineFunction({
      name: "$channelNames",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, guild, sep) =>
        list(
          (await guildChannels(discord(ctx).client, contextGuild(ctx, "$channelNames", guild))).map(
            (c) => c.name ?? "",
          ),
          sep,
        ),
    }),
    defineFunction({
      name: "$channelPermissions",
      args: [arg.string(), arg.enum(enumOf("PermissionOverwritesProperty")), arg.string().optional()],
      run: (ctx, id, prop, sep) =>
        then(channelOf(ctx, "$channelPermissions", id), (c) =>
          list(
            (c.permission_overwrites ?? []).map((o) => {
              if (prop === "id") return o.id
              if (prop === "type") return o.type === 0 ? "Role" : "Member"
              return list(permNames(BigInt(prop === "allow" ? o.allow : o.deny)), sep)
            }),
            sep,
          ),
        ),
    }),
    defineFunction({
      name: "$channelPermissionsFor",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, id, target, sep) => {
        const p = await permsOf(discord(ctx).client, await channelOf(ctx, "$channelPermissionsFor", id), target)
        return p === undefined ? undefined : list(permNames(p), sep)
      },
    }),
    defineFunction({
      name: "$channelPermissionsOf",
      args: [arg.string(), arg.string(), arg.enum(enumOf("PermissionsStateType")), arg.string().optional()],
      run: (ctx, id, target, state, sep) =>
        then(channelOf(ctx, "$channelPermissionsOf", id), (c) => {
          const o = c.permission_overwrites?.find((x) => x.id === target)
          return o ? list(permNames(BigInt(state === "allow" ? o.allow : o.deny)), sep) : undefined
        }),
    }),
    listGetter("$channelPinnedMessages", async (c, ctx) => {
      const pins = await maybe(
        discord(ctx).client.rest.request<{ items: { message: APIMessage }[] }>(
          "GET",
          `/channels/${c.id}/messages/pins?limit=50`,
        ),
      )
      return pins?.items.map((p) => p.message.id)
    }),
    getter("$channelPosition", (c) => c.position),
    getter("$channelRawData", (c) => plain(c)),
    getter("$channelSlowmode", (c) => c.rate_limit_per_user ?? 0),
    listGetter("$channelTags", (c) => c.applied_tags),
    listGetter("$channelThreadIDs", (c, ctx) =>
      cachedChannels(ctx)
        .filter((x) => x.parent_id === c.id && isThread(x))
        .map((x) => x.id),
    ),
    getter("$channelTopic", (c) => c.topic ?? undefined),
    getter("$channelType", (c) => typeName(c.type)),
    getter("$channelURL", (c) => `https://discord.com/channels/${c.guild_id ?? "@me"}/${c.id}`),
    getter("$channelUserLimit", (c) => c.user_limit ?? 0),
    getter("$channelVoiceMemberCount", (c, ctx) => (isVoice(c) ? voiceStates(discord(ctx).client, c).length : null)),
    listGetter("$channelVoiceMemberIDs", (c, ctx) => (isVoice(c) ? voiceStates(discord(ctx).client, c) : undefined)),
    getter("$channelVoiceRegion", (c) => c.rtc_region ?? undefined),
    defineFunction({
      name: "$channelWebhooks",
      brackets: false,
      args: [arg.string(), arg.enum(enumOf("WebhookProperty")).optional(), arg.string().optional()],
      run: async (ctx, id, prop, sep) => {
        const c = await channelOf(ctx, "$channelWebhooks", id)
        const hooks = await maybe(discord(ctx).client.rest.request<APIWebhook[]>("GET", `/channels/${c.id}/webhooks`))
        if (!hooks) return undefined
        return prop
          ? list(
              hooks.map((w) => webhookProp(w, prop)),
              sep,
            )
          : plain(hooks)
      },
    }),
    defineFunction({
      name: "$dmChannelID",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, user) => {
        const dm = await maybe(
          discord(ctx).client.rest.request<{ id: string }>("POST", "/users/@me/channels", {
            recipient_id: contextUser(ctx, "$dmChannelID", user),
          }),
        )
        return dm?.id
      },
    }),
    getter("$firstMessageID", async (c, ctx) => {
      const msgs = await maybe(
        discord(ctx).client.rest.request<APIMessage[]>("GET", `/channels/${c.id}/messages?after=0&limit=1`),
      )
      return msgs ? (msgs[0]?.id ?? null) : null
    }),
    getter("$forumDefaultLayout", (c) => enumOf("ForumLayoutType")[c.default_forum_layout ?? -1]),
    getter("$forumDefaultReactionEmoji", (c, ctx) => {
      const e = c.default_reaction_emoji
      if (!e?.emoji_id) return e?.emoji_name ?? undefined
      const guild = discord(ctx).client.cache.guilds.get(c.guild_id ?? "")
      const found = guild?.emojis.find((x) => x.id === e.emoji_id)
      return found ? emojiText(found.id, found.name, found.animated) : undefined
    }),
    getter("$forumDefaultSortOrder", (c) => enumOf("SortOrderType")[c.default_sort_order ?? -1]),
    getter("$forumDefaultThreadArchiveDuration", (c) =>
      Object.keys(ARCHIVE).find((k) => ARCHIVE[k] === c.default_auto_archive_duration),
    ),
    getter("$forumDefaultThreadSlowmode", (c) => c.default_thread_rate_limit_per_user),
    defineFunction({
      name: "$forumTags",
      args: [arg.string(), arg.enum(enumOf("ForumTagProperty")).optional(), arg.string().optional()],
      run: (ctx, id, prop, sep) =>
        then(channelOf(ctx, "$forumTags", id), (c) => {
          const tags = c.available_tags
          if (!tags) return undefined
          return prop
            ? list(
                tags.map((t) => tagProp(t, prop)),
                sep,
              )
            : plain(tags)
        }),
    }),
    defineFunction({
      name: "$getForumTag",
      args: [arg.string(), arg.string(), arg.enum(enumOf("ForumTagProperty")).optional()],
      run: (ctx, id, tagId, prop) =>
        then(channelOf(ctx, "$getForumTag", id), (c) => {
          const tag = forumTag(c, tagId)
          return prop ? tagProp(tag, prop) : plain(tag)
        }),
    }),
    defineFunction({
      name: "$getThreadMembers",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, sep) => {
        const ids = await getThreadMembers(ctx, await channelOf(ctx, "$getThreadMembers", id))
        return ids.length ? list(ids, sep) : undefined
      },
    }),
    defineFunction({
      name: "$guildChannelID",
      brackets: false,
      args: [arg.string(), arg.string()],
      run: async (ctx, guild, name) => {
        if (guild === undefined && name === undefined) return contextChannel(ctx, "$guildChannelID")
        const channels = await guildChannels(discord(ctx).client, contextGuild(ctx, "$guildChannelID", guild))
        return channels.find((c) => c.name === name)?.id
      },
    }),
    getter("$isThread", (c) => isThread(c)),
    getter("$isThreadOnly", (c) => c.type === 15 || c.type === 16),
    defineFunction({
      name: "$lastMessageID",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, user) => {
        const { client } = discord(ctx)
        const cid = contextChannel(ctx, "$lastMessageID", id)
        if (user) {
          const msgs = await maybe(client.rest.request<APIMessage[]>("GET", `/channels/${cid}/messages?limit=100`))
          return msgs?.find((m) => m.author.id === user)?.id
        }
        return (await client.rest.request<Ch>("GET", `/channels/${cid}`)).last_message_id ?? undefined
      },
    }),
    defineFunction({
      name: "$lastPinTimestamp",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, id) => {
        const c = await discord(ctx).client.rest.request<Ch>(
          "GET",
          `/channels/${contextChannel(ctx, "$lastPinTimestamp", id)}`,
        )
        return c.last_pin_timestamp ? Date.parse(c.last_pin_timestamp) : undefined
      },
    }),
    defineFunction({
      name: "$randomChannelID",
      brackets: false,
      args: [arg.enum(types).rest()],
      run: (ctx, wanted) => {
        const nums = wanted.map((t) => CHANNEL_TYPES[t])
        return random(cachedChannels(ctx).filter((c) => !nums.length || nums.includes(c.type)))?.id
      },
    }),
    defineFunction({
      name: "$randomGuildChannelID",
      brackets: false,
      args: [arg.string(), arg.enum(types).optional().rest()],
      run: async (ctx, guild, wanted) => {
        const nums = wanted.map((t) => CHANNEL_TYPES[t])
        const channels = await guildChannels(discord(ctx).client, contextGuild(ctx, "$randomGuildChannelID", guild))
        return random(channels.filter((c) => !nums.length || nums.includes(c.type)))?.id
      },
    }),
    getter("$threadIsArchived", (c) => !!c.thread_metadata?.archived),
    getter("$threadIsLocked", (c) => !!c.thread_metadata?.locked),
    getter("$threadOwnerID", (c) => c.owner_id),
    getter("$threadStarterMessageID", async (c, ctx) => {
      if (!isThread(c)) return undefined
      const m = await maybe(
        discord(ctx).client.rest.request<APIMessage>("GET", `/channels/${c.parent_id}/messages/${c.id}`),
      )
      return m?.id ?? null
    }),
    getter("$threadTotalMessagesSent", (c) => c.total_message_sent ?? 0),
  ],
})

async function getThreadMembers(ctx: Ctx, c: Ch): Promise<string[]> {
  const members = await maybe(
    discord(ctx).client.rest.request<{ user_id: string }[]>("GET", `/channels/${c.id}/thread-members`),
  )
  return members?.map((m) => m.user_id) ?? []
}
