import type { APIMessage } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, Signal, type Value } from "@/core"
import { contextChannel, contextGuild, contextUser, discord, outputChannel } from "@/discord/data"
import {
  ARCHIVE,
  bit,
  CHANNEL_TYPES,
  type Ch,
  channelOf,
  enumOf,
  isThread,
  maybe,
  ok,
  parseEmoji,
  resetContainer,
  type Tag,
} from "@/discord/shared/channel"
import { request } from "@/discord/shared/guild"
import { MAX_PAGINATED } from "@/discord/shared/paginate"
import { list, plain, snowflakeTime } from "@/discord/views"

const perms = enumOf("PermissionFlagsBits")
const archive = enumOf("ThreadAutoArchiveDuration")
type Overwrites = { id: string; allow: bigint; deny: bigint }[]
const drafts = (ctx: Ctx): Overwrites => {
  ctx.data.permissionOverwrites ??= []
  return ctx.data.permissionOverwrites as Overwrites
}

const edit = (ctx: Ctx, fn: string, id: string | undefined, body: unknown, reason?: string) =>
  ok(request(ctx, "PATCH", `/channels/${contextChannel(ctx, fn, id)}`, body, reason))

const roleIds = async (ctx: Ctx, guild: string) => (await discord(ctx).client.fetchGuild(guild)).roles.map((r) => r.id)

const parseOverwrite = (text: string): [string, boolean | null] => {
  const value = ({ "+": true, "-": false, "/": null } as Record<string, boolean | null>)[text[0] ?? ""]
  const name = perms.find((p) => p.toLowerCase() === text.slice(1).toLowerCase())
  if (value === undefined || !name)
    throw new DefeatError(`Invalid overwrite permission "${text}", use +Name, -Name or /Name`)
  return [name, value]
}

const applyChanges = (allow: bigint, deny: bigint, changes: [string, boolean | null][]) => {
  for (const [name, value] of changes) {
    const b = bit(name)
    allow &= ~b
    deny &= ~b
    if (value === true) allow |= b
    else if (value === false) deny |= b
  }
  return { allow, deny }
}

const setOverwrite = async (ctx: Ctx, fn: string, id: string, target: string, changes: [string, boolean | null][]) => {
  const c = await channelOf(ctx, fn, id)
  const old = c.permission_overwrites?.find((o) => o.id === target)
  const { allow, deny } = applyChanges(BigInt(old?.allow ?? 0), BigInt(old?.deny ?? 0), changes)
  const type = old?.type ?? ((await roleIds(ctx, c.guild_id ?? "")).includes(target) ? 0 : 1)
  return ok(
    request(ctx, "PUT", `/channels/${c.id}/permissions/${target}`, {
      allow: String(allow),
      deny: String(deny),
      type,
    }),
  )
}

const permEdit = (name: string, value: boolean | null) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.enum(perms).rest()],
    run: (ctx, id, target, names) =>
      setOverwrite(
        ctx,
        name,
        id,
        target,
        names.map((n) => [n, value]),
      ),
  })

const thread = async (ctx: Ctx, fn: string, id: string | undefined, body: unknown, reason?: string) => {
  const c = await channelOf(ctx, fn, id)
  return isThread(c) && edit(ctx, fn, c.id, body, reason)
}

const threadToggle = (name: string, body: unknown) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, reason) => thread(ctx, name, id, body, reason),
  })

const postTags = (name: string, merge: (old: string[], tags: string[]) => string[]) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string().optional(), arg.string().rest()],
    run: async (ctx, id, reason, tags) => {
      const c = await channelOf(ctx, name, id)
      return edit(ctx, name, c.id, { applied_tags: merge(c.applied_tags ?? [], tags.filter(Boolean)) }, reason)
    },
  })

const voiceState = (name: string, body: unknown) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string().optional()],
    run: (ctx, guild, user, reason) =>
      ok(
        request(
          ctx,
          "PATCH",
          `/guilds/${contextGuild(ctx, name, guild)}/members/${contextUser(ctx, name, user)}`,
          body,
          reason,
        ),
      ),
  })

const purge = async (ctx: Ctx, fn: string, id: string, amount: number, keep: (m: APIMessage) => boolean) => {
  const cid = contextChannel(ctx, fn, id)
  let count = 0
  let before = ""
  for (let left = amount; left > 0; left -= 100) {
    const msgs = await maybe(
      request<APIMessage[]>(ctx, "GET", `/channels/${cid}/messages?limit=${Math.min(left, 100)}${before}`),
    )
    if (!msgs?.length) break
    const ids = msgs.filter((m) => keep(m) && Date.now() - snowflakeTime(m.id) < 1_209_600_000).map((m) => m.id)
    const done =
      ids.length > 1
        ? await ok(request(ctx, "POST", `/channels/${cid}/messages/bulk-delete`, { messages: ids }))
        : ids.length === 1
          ? await ok(request(ctx, "DELETE", `/channels/${cid}/messages/${ids[0]}`))
          : true
    if (!done) break
    count += ids.length
    before = `&before=${msgs.at(-1)?.id}`
  }
  return count
}

const createInvite = async (
  ctx: Ctx,
  fn: string,
  id: string,
  maxUses: number | undefined,
  maxAge: number | undefined,
  reason: string | undefined,
  extra: object,
) => {
  const invite = await maybe(
    request<{ code: string }>(
      ctx,
      "POST",
      `/channels/${contextChannel(ctx, fn, id)}/invites`,
      { max_uses: maxUses || undefined, max_age: maxAge, unique: true, ...extra },
      reason,
    ),
  )
  return invite?.code
}

const stageChannel = (ctx: Ctx, id: string) => {
  for (const g of discord(ctx).client.cache.guilds.values()) {
    const found = (g as { stage_instances?: { id: string; channel_id: string }[] }).stage_instances?.find(
      (s) => s.id === id,
    )
    if (found) return found.channel_id
  }
  return id
}

const setTags = (ctx: Ctx, c: Ch, tags: Partial<Tag>[]) =>
  request<Ch>(ctx, "PATCH", `/channels/${c.id}`, { available_tags: tags })

const cache = (ctx: Ctx, g: string | undefined, channels: Ch[]) => {
  const { client } = discord(ctx)
  for (const c of channels) {
    if (!g || c.guild_id !== g) continue
    client.cache.rememberChannel(c as never)
  }
}

export default [
  permEdit("$addChannelPerms", true),
  permEdit("$removeChannelPerms", false),
  permEdit("$deleteChannelPerms", null),
  defineFunction({
    name: "$modifyChannelPerms",
    args: [arg.string(), arg.string(), arg.string().rest()],
    run: (ctx, id, target, raw) => setOverwrite(ctx, "$modifyChannelPerms", id, target, raw.map(parseOverwrite)),
  }),
  defineFunction({
    name: "$addPermissionOverwrite",
    args: [arg.string(), arg.string().rest()],
    run: (ctx, target, raw) => {
      drafts(ctx).push({ id: target, ...applyChanges(0n, 0n, raw.map(parseOverwrite)) })
    },
  }),
  defineFunction({
    name: "$clearChannelPerms",
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, target) => {
      const cid = contextChannel(ctx, "$clearChannelPerms", id)
      return target
        ? ok(request(ctx, "DELETE", `/channels/${cid}/permissions/${target}`))
        : edit(ctx, "$clearChannelPerms", cid, { permission_overwrites: [] })
    },
  }),
  defineFunction({
    name: "$cloneChannelPerms",
    args: [arg.string(), arg.string()],
    run: async (ctx, from, to) =>
      edit(ctx, "$cloneChannelPerms", to, {
        permission_overwrites: (await channelOf(ctx, "$cloneChannelPerms", from)).permission_overwrites ?? [],
      }),
  }),
  postTags("$addPostTags", (old, tags) => [...new Set([...old, ...tags])]),
  postTags("$modifyPostTags", (old, tags) => [
    ...new Set([...old.filter((t) => !tags.includes(t)), ...tags.filter((t) => !old.includes(t))]),
  ]),
  defineFunction({
    name: "$setPostTags",
    args: [arg.string(), arg.string().optional(), arg.string().optional().rest()],
    run: (ctx, id, reason, tags) => edit(ctx, "$setPostTags", id, { applied_tags: tags.filter(Boolean) }, reason),
  }),
  defineFunction({
    name: "$addThreadMember",
    args: [arg.string(), arg.string(), arg.string()],
    run: (ctx, _guild, id, user) =>
      ok(request(ctx, "PUT", `/channels/${contextChannel(ctx, "$addThreadMember", id)}/thread-members/${user}`)),
  }),
  defineFunction({
    name: "$removeThreadMember",
    args: [arg.string(), arg.string(), arg.string()],
    run: (ctx, _guild, id, user) =>
      ok(request(ctx, "DELETE", `/channels/${contextChannel(ctx, "$removeThreadMember", id)}/thread-members/${user}`)),
  }),
  threadToggle("$archiveThread", { archived: true }),
  threadToggle("$unarchiveThread", { archived: false }),
  threadToggle("$lockThread", { locked: true }),
  threadToggle("$unlockThread", { locked: false }),
  defineFunction({
    name: "$clearMessages",
    args: [arg.string(), arg.number(), arg.bool().optional(), arg.bool().optional()],
    run: (ctx, id, amount, pinned, bots) =>
      purge(
        ctx,
        "$clearMessages",
        id,
        amount,
        (m) => !(pinned === false && m.pinned) && !(bots === false && m.author.bot),
      ),
  }),
  defineFunction({
    name: "$clearUserMessages",
    args: [arg.string(), arg.string(), arg.number(), arg.bool().optional()],
    run: (ctx, id, user, amount, pinned) =>
      purge(ctx, "$clearUserMessages", id, amount, (m) => !(pinned === false && m.pinned) && m.author.id === user),
  }),
  defineFunction({
    name: "$cloneChannel",
    args: [arg.string(), arg.string().optional()],
    run: async (ctx, id, name) => {
      const c = await channelOf(ctx, "$cloneChannel", id)
      const keys = [
        "type",
        "topic",
        "nsfw",
        "bitrate",
        "user_limit",
        "rate_limit_per_user",
        "position",
        "parent_id",
        "permission_overwrites",
        "rtc_region",
        "video_quality_mode",
        "default_auto_archive_duration",
        "available_tags",
        "default_reaction_emoji",
        "default_sort_order",
        "default_forum_layout",
        "default_thread_rate_limit_per_user",
      ] as const
      const body = Object.fromEntries(keys.filter((k) => c[k] !== undefined).map((k) => [k, c[k]]))
      const made = await maybe(
        request<Ch>(ctx, "POST", `/guilds/${c.guild_id}/channels`, { ...body, name: name || c.name }),
      )
      return made?.id
    },
  }),
  defineFunction({
    name: "$createChannel",
    args: [
      arg.string(),
      arg.string(),
      arg.enum(enumOf("ChannelType")),
      arg.string().optional(),
      arg.string().optional(),
    ],
    run: async (ctx, guild, name, type, topic, parent) => {
      const g = contextGuild(ctx, "$createChannel", guild)
      const roles = await roleIds(ctx, g)
      const overwrites = drafts(ctx).map((o) => ({
        id: o.id,
        type: roles.includes(o.id) ? 0 : 1,
        allow: String(o.allow),
        deny: String(o.deny),
      }))
      delete ctx.data.permissionOverwrites
      const made = await maybe(
        request<Ch>(ctx, "POST", `/guilds/${g}/channels`, {
          name,
          type: CHANNEL_TYPES[type],
          topic: topic || undefined,
          parent_id: parent || undefined,
          permission_overwrites: overwrites.length ? overwrites : undefined,
        }),
      )
      return made?.id
    },
  }),
  defineFunction({
    name: "$createForumPost",
    args: [arg.string(), arg.string(), arg.string().optional(), arg.string().optional().rest()],
    run: async (ctx, id, title, description, tags) => {
      const { container } = discord(ctx)
      container.content = description ?? ""
      const message = container.payload() ?? { content: "" }
      const files = container.files
      resetContainer(ctx)
      const made = await maybe(
        request<Ch>(
          ctx,
          "POST",
          `/channels/${contextChannel(ctx, "$createForumPost", id)}/threads`,
          { name: title, applied_tags: tags.filter(Boolean), message },
          undefined,
          files,
        ),
      )
      return made?.id
    },
  }),
  defineFunction({
    name: "$createForumTag",
    args: [arg.string(), arg.string(), arg.string().optional(), arg.bool().optional()],
    run: async (ctx, id, name, emoji, moderated) => {
      const c = await channelOf(ctx, "$createForumTag", id)
      const e = parseEmoji(emoji)
      const tag = { name, emoji_id: e?.id ?? null, emoji_name: e?.name ?? null, moderated: moderated || false }
      const updated = await maybe(setTags(ctx, c, [...(c.available_tags ?? []), tag]))
      return updated?.available_tags?.at(-1)?.id
    },
  }),
  defineFunction({
    name: "$editForumTag",
    args: [arg.string(), arg.string(), arg.string().optional(), arg.string().optional(), arg.bool().optional()],
    run: async (ctx, id, tagId, name, emoji, moderated) => {
      const c = await channelOf(ctx, "$editForumTag", id)
      const tags = c.available_tags ?? []
      const tag = tags.find((t) => t.id === tagId)
      if (!tag) throw new DefeatError(`Invalid forum tag "${tagId}"`)
      const e = emoji === undefined ? undefined : parseEmoji(emoji)
      const changed = {
        ...tag,
        ...(name ? { name } : {}),
        ...(e ? { emoji_id: e.id, emoji_name: e.name } : {}),
        ...(moderated === undefined ? {} : { moderated }),
      }
      return ok(
        setTags(
          ctx,
          c,
          tags.map((t) => (t.id === tagId ? changed : t)),
        ),
      )
    },
  }),
  defineFunction({
    name: "$deleteForumTags",
    args: [arg.string(), arg.string().rest()],
    run: async (ctx, id, ids) => {
      const c = await channelOf(ctx, "$deleteForumTags", id)
      return ok(
        setTags(
          ctx,
          c,
          (c.available_tags ?? []).filter((t) => !ids.includes(t.id)),
        ),
      )
    },
  }),
  defineFunction({
    name: "$createInvite",
    args: [
      arg.string(),
      arg.number().optional(),
      arg.number().optional(),
      arg.string().optional(),
      arg.string().rest().optional(),
    ],
    run: (ctx, id, maxUses, maxAge, reason, roles = []) =>
      createInvite(ctx, "$createInvite", id, maxUses, maxAge, reason, { role_ids: roles.length ? roles : undefined }),
  }),
  defineFunction({
    name: "$createTargetedInvite",
    args: [
      arg.string(),
      arg.number().optional(),
      arg.number().optional(),
      arg.string().optional(),
      arg.string().rest(),
    ],
    run: (ctx, id, maxUses, maxAge, reason, given) => {
      const users = given.filter((u) => u !== "")
      if (!users.length) throw new DefeatError("$createTargetedInvite needs at least one user ID")
      return createInvite(ctx, "$createTargetedInvite", id, maxUses, maxAge, reason, { target_user_ids: users })
    },
  }),
  defineFunction({
    name: "$createStageInstance",
    args: [
      arg.string(),
      arg.string(),
      arg.enum(enumOf("StageInstancePrivacyLevel")).optional(),
      arg.bool().optional(),
      arg.string().optional(),
    ],
    run: async (ctx, id, topic, level, notify, event) => {
      const made = await maybe(
        request<{ id: string }>(ctx, "POST", "/stage-instances", {
          channel_id: contextChannel(ctx, "$createStageInstance", id),
          topic,
          privacy_level: level ? enumOf("StageInstancePrivacyLevel").indexOf(level) + 1 : undefined,
          send_start_notification: notify,
          guild_scheduled_event_id: event || undefined,
        }),
      )
      return made?.id
    },
  }),
  defineFunction({
    name: "$editStageInstance",
    args: [arg.string(), arg.string().optional(), arg.enum(enumOf("StageInstancePrivacyLevel")).optional()],
    run: (ctx, id, topic, level) =>
      ok(
        request(ctx, "PATCH", `/stage-instances/${stageChannel(ctx, id)}`, {
          topic: topic || undefined,
          privacy_level: level ? enumOf("StageInstancePrivacyLevel").indexOf(level) + 1 : undefined,
        }),
      ),
  }),
  defineFunction({
    name: "$deleteStageInstance",
    args: [arg.string()],
    run: (ctx, id) => ok(request(ctx, "DELETE", `/stage-instances/${stageChannel(ctx, id)}`)),
  }),
  defineFunction({
    name: "$getStageInstance",
    args: [arg.string(), arg.enum(enumOf("StageProperty")).optional()],
    run: async (ctx, id, prop) => {
      const s = await request<{
        id: string
        channel_id: string
        guild_id: string
        topic: string
        privacy_level: number
        guild_scheduled_event_id: string | null
      }>(ctx, "GET", `/stage-instances/${stageChannel(ctx, id)}`)
      if (!prop) return plain(s)
      const props: Record<string, Value> = {
        id: s.id,
        channelID: s.channel_id,
        guildID: s.guild_id,
        topic: s.topic,
        timestamp: snowflakeTime(s.id),
        privacyLevel: enumOf("StageInstancePrivacyLevel")[s.privacy_level - 1] ?? null,
        eventId: s.guild_scheduled_event_id,
      }
      return props[prop]
    },
  }),
  defineFunction({
    name: "$createThread",
    args: [
      arg.string().optional(),
      arg.string(),
      arg.string().optional(),
      arg.bool().optional(),
      arg.string().optional(),
    ],
    run: async (ctx, id, name, message, priv, reason) => {
      const cid = contextChannel(ctx, "$createThread", id)
      const made = await maybe(
        message
          ? request<Ch>(ctx, "POST", `/channels/${cid}/messages/${message}/threads`, { name }, reason)
          : request<Ch>(ctx, "POST", `/channels/${cid}/threads`, { name, type: priv ? 12 : 11 }, reason),
      )
      return made?.id
    },
  }),
  defineFunction({
    name: "$deleteThread",
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, reason) =>
      ok(request(ctx, "DELETE", `/channels/${contextChannel(ctx, "$deleteThread", id)}`, undefined, reason)),
  }),
  defineFunction({
    name: "$deleteChannels",
    args: [arg.string().rest()],
    run: async (ctx, ids) => {
      let count = 0
      for (const id of ids) if (await ok(request(ctx, "DELETE", `/channels/${id}`))) count++
      return count
    },
  }),
  defineFunction({
    name: "$fetchChannels",
    brackets: false,
    args: [arg.string(), arg.string().optional()],
    run: async (ctx, guild, id) => {
      const g = contextGuild(ctx, "$fetchChannels", guild)
      if (id) {
        const c = await request<Ch>(ctx, "GET", `/channels/${id}`)
        if (c.guild_id !== g) throw new DefeatError(`$fetchChannels: channel ${id} is not in guild ${g}`)
        cache(ctx, g, [c])
        return
      }
      const channels = await request<Ch[]>(ctx, "GET", `/guilds/${g}/channels`)
      cache(
        ctx,
        g,
        channels.map((c) => (c.guild_id === undefined ? { ...c, guild_id: g } : c)),
      )
    },
  }),
  defineFunction({
    name: "$fetchThreads",
    brackets: false,
    args: [arg.string(), arg.bool().optional(), arg.bool().optional()],
    run: async (ctx, id, archived, priv) => {
      const c = await channelOf(ctx, "$fetchThreads", id)
      const g = c.guild_id
      if (!g) return
      const own = (threads: Ch[]) => threads.map((t) => (t.guild_id === undefined ? { ...t, guild_id: g } : t))
      if (!archived) {
        const active = await maybe(request<{ threads: Ch[] }>(ctx, "GET", `/guilds/${g}/threads/active`))
        cache(ctx, g, own(active?.threads ?? []))
        return
      }
      let before = ""
      for (;;) {
        const page = await maybe(
          request<{
            threads: (Ch & { thread_metadata: { archive_timestamp: string } })[]
            has_more: boolean
          }>(ctx, "GET", `/channels/${c.id}/threads/archived/${priv ? "private" : "public"}?limit=100${before}`),
        )
        if (!page) return
        cache(ctx, g, own(page.threads))
        const last = page.threads.at(-1)
        if (!page.has_more || !last) return
        before = `&before=${encodeURIComponent(last.thread_metadata.archive_timestamp)}`
      }
    },
  }),
  defineFunction({
    name: "$followChannel",
    args: [arg.string(), arg.string(), arg.string().optional()],
    run: async (ctx, news, target, reason) => {
      const res = await maybe(
        request<{ webhook_id: string }>(
          ctx,
          "POST",
          `/channels/${news}/followers`,
          { webhook_channel_id: target },
          reason,
        ),
      )
      return res?.webhook_id
    },
  }),
  defineFunction({
    name: "$sendMessage",
    args: [arg.string(), arg.string().optional(), arg.bool().optional()],
    run: async (ctx, id, content, returnId) => {
      const { container } = discord(ctx)
      container.content = content ?? ""
      const channel = outputChannel(ctx, "$sendMessage", id)
      const payload = container.payload(undefined, channel)
      const files = container.files
      resetContainer(ctx)
      if (!payload) return undefined
      const sent = await request<APIMessage>(ctx, "POST", `/channels/${channel}/messages`, payload, undefined, files)
      return returnId ? sent.id : undefined
    },
  }),
  defineFunction({
    name: "$setChannelArchiveDuration",
    args: [arg.string(), arg.enum(archive), arg.string().optional()],
    run: (ctx, id, d, reason) =>
      edit(ctx, "$setChannelArchiveDuration", id, { default_auto_archive_duration: ARCHIVE[d] }, reason),
  }),
  defineFunction({
    name: "$setDefaultThreadArchiveDuration",
    args: [arg.string(), arg.enum(archive), arg.string().optional()],
    run: (ctx, id, d, reason) =>
      edit(ctx, "$setDefaultThreadArchiveDuration", id, { default_auto_archive_duration: ARCHIVE[d] }, reason),
  }),
  defineFunction({
    name: "$setThreadArchiveDuration",
    args: [arg.string(), arg.enum(archive), arg.string().optional()],
    run: (ctx, id, d, reason) =>
      edit(ctx, "$setThreadArchiveDuration", id, { auto_archive_duration: ARCHIVE[d] }, reason),
  }),
  defineFunction({
    name: "$setChannelCategory",
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, parent) => edit(ctx, "$setChannelCategory", id, { parent_id: parent || null }),
  }),
  defineFunction({
    name: "$setChannelNSFW",
    args: [arg.string(), arg.bool().optional()],
    run: (ctx, id, state) => edit(ctx, "$setChannelNSFW", id, { nsfw: state ?? false }),
  }),
  defineFunction({
    name: "$setChannelName",
    args: [arg.string(), arg.string()],
    run: (ctx, id, name) => edit(ctx, "$setChannelName", id, { name }),
  }),
  defineFunction({
    name: "$setChannelSlowmode",
    args: [arg.string(), arg.number().optional()],
    run: (ctx, id, seconds) => edit(ctx, "$setChannelSlowmode", id, { rate_limit_per_user: seconds ?? 0 }),
  }),
  defineFunction({
    name: "$setChannelTopic",
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, topic) => edit(ctx, "$setChannelTopic", id, { topic: topic || null }),
  }),
  defineFunction({
    name: "$setDefaultForumLayout",
    args: [arg.string(), arg.enum(enumOf("ForumLayoutType")), arg.string().optional()],
    run: (ctx, id, layout, reason) =>
      edit(
        ctx,
        "$setDefaultForumLayout",
        id,
        { default_forum_layout: enumOf("ForumLayoutType").indexOf(layout) },
        reason,
      ),
  }),
  defineFunction({
    name: "$setDefaultReactionEmoji",
    args: [arg.string(), arg.string().optional(), arg.string().optional()],
    run: (ctx, id, emoji, reason) => {
      const e = parseEmoji(emoji)
      return edit(
        ctx,
        "$setDefaultReactionEmoji",
        id,
        { default_reaction_emoji: e ? { emoji_id: e.id, emoji_name: e.name } : null },
        reason,
      )
    },
  }),
  defineFunction({
    name: "$setDefaultSortOrder",
    args: [arg.string(), arg.enum(enumOf("SortOrderType")).optional(), arg.string().optional()],
    run: (ctx, id, order, reason) =>
      edit(
        ctx,
        "$setDefaultSortOrder",
        id,
        { default_sort_order: order ? enumOf("SortOrderType").indexOf(order) : null },
        reason,
      ),
  }),
  defineFunction({
    name: "$setDefaultThreadSlowmode",
    args: [arg.string(), arg.number(), arg.string().optional()],
    run: (ctx, id, seconds, reason) =>
      edit(ctx, "$setDefaultThreadSlowmode", id, { default_thread_rate_limit_per_user: seconds }, reason),
  }),
  defineFunction({
    name: "$setVoiceBitrate",
    args: [arg.string(), arg.number(), arg.string().optional()],
    run: (ctx, id, bitrate, reason) => edit(ctx, "$setVoiceBitrate", id, { bitrate }, reason),
  }),
  defineFunction({
    name: "$setVoiceRegion",
    args: [arg.string(), arg.enum(enumOf("VoiceRegionType")).optional(), arg.string().optional()],
    run: (ctx, id, region, reason) => edit(ctx, "$setVoiceRegion", id, { rtc_region: region ?? null }, reason),
  }),
  defineFunction({
    name: "$setVoiceUserLimit",
    args: [arg.string(), arg.number(), arg.string().optional()],
    run: (ctx, id, limit, reason) => edit(ctx, "$setVoiceUserLimit", id, { user_limit: limit }, reason),
  }),
  defineFunction({
    name: "$setVoiceVideoQuality",
    args: [arg.string(), arg.enum(enumOf("VideoQualityMode")), arg.string().optional()],
    run: (ctx, id, quality, reason) =>
      edit(
        ctx,
        "$setVoiceVideoQuality",
        id,
        { video_quality_mode: enumOf("VideoQualityMode").indexOf(quality) + 1 },
        reason,
      ),
  }),
  voiceState("$setVoiceDeaf", { deaf: true }),
  voiceState("$setVoiceUndeaf", { deaf: false }),
  voiceState("$setVoiceMute", { mute: true }),
  voiceState("$setVoiceUnmute", { mute: false }),
  defineFunction({
    name: "$startTyping",
    brackets: false,
    args: [arg.string()],
    run: async (ctx, id) => {
      await maybe(request(ctx, "POST", `/channels/${contextChannel(ctx, "$startTyping", id)}/typing`))
    },
  }),
  defineFunction({
    name: "$transcript",
    args: [arg.string(), arg.string(), arg.lazy(), arg.string().optional(), arg.bool().optional()],
    run: async (ctx, id, name, code, sep, full) => {
      const cid = contextChannel(ctx, "$transcript", id)
      const messages: APIMessage[] = []
      for (let before = ""; messages.length < MAX_PAGINATED; ) {
        const page = await request<APIMessage[]>(ctx, "GET", `/channels/${cid}/messages?limit=100${before}`)
        const last = page.at(-1)
        if (!last || `&before=${last.id}` === before) break
        messages.push(...page.slice(0, MAX_PAGINATED - messages.length))
        if (page.length < 100) break
        before = `&before=${last.id}`
      }
      const out: Value[] = []
      const outer = ctx.scope
      try {
        for (const m of messages.reverse()) {
          ctx.scope = outer.child()
          ctx.scope.set(name, full ? plain(m) : m.id)
          const r = await code()
          ctx.scope.release()
          if (!(r instanceof Signal)) out.push(r)
          else if (r.type === "return") out.push(r.value)
          else if (r.type === "break") break
          else if (r.type !== "continue") return r
        }
      } finally {
        ctx.scope = outer
      }
      return list(out, sep)
    },
  }),
]
