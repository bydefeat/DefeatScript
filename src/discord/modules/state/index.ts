import {
  type APIAuditLogEntry,
  type APIAutoModerationRule,
  type APIEmoji,
  type APIEntitlement,
  type APIGuild,
  type APIGuildForumChannel,
  type APIGuildMember,
  type APIGuildScheduledEvent,
  type APIGuildVoiceChannel,
  type APIMessage,
  type APIRole,
  type APISoundboardSound,
  type APIStageInstance,
  type APISticker,
  type APISubscription,
  type APIThreadChannel,
  type APIUser,
  type APIVoiceState,
  AuditLogEvent,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  ChannelFlags,
  ChannelType,
  EntitlementType,
  type GatewayGuildCreateDispatchData,
  type GatewayInviteCreateDispatchData,
  type GatewayPresenceUpdateDispatchData,
  type GatewayVoiceChannelEffectSendDispatchData,
  type GatewayVoiceServerUpdateDispatchData,
  GuildMemberFlags,
  GuildMFALevel,
  GuildNSFWLevel,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  GuildScheduledEventStatus,
  GuildSystemChannelFlags,
  GuildVerificationLevel,
  InteractionType,
  InviteTargetType,
  InviteType,
  MessageFlags,
  MessageType,
  PermissionFlagsBits,
  StageInstancePrivacyLevel,
  StickerFormatType,
  SubscriptionStatus,
  UserFlags,
  VoiceChannelEffectSendAnimationType,
} from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule, type FunctionDef } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { discord } from "@/discord/data"
import { avatarURL, CDN, plain, snowflakeTime } from "@/discord/views"

type Env = { client: DefeatClient; now: unknown; old: unknown }
type Getter<T> = (x: T, sep: string | undefined, env: Env) => unknown
type Table = Record<string, Getter<never>>

const list = (a: readonly unknown[] | null | undefined, sep?: string) =>
  a == null ? null : sep === undefined ? a : a.join(sep)
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)
const hex = (n: number | null | undefined) => (n == null ? null : `#${n.toString(16).padStart(6, "0")}`)
const named = (e: object, v: unknown) => (v == null ? null : ((e as Record<string, unknown>)[String(v)] ?? null))
const flagNames = (bits: number | string | bigint | null | undefined, e: object) => {
  const b = BigInt(bits ?? 0)
  return Object.entries(e)
    .filter(
      ([k, v]) => typeof v !== "string" && Number.isNaN(Number(k)) && BigInt(v) !== 0n && (b & BigInt(v)) === BigInt(v),
    )
    .map(([k]) => k)
}
const image = (path: string, hash: string | null | undefined) =>
  hash ? `${CDN}/${path}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}` : null
const emojiText = (e: { id?: string | null; name?: string | null; animated?: boolean } | null | undefined) =>
  !e ? null : e.id ? `<${e.animated ? "a" : ""}:${e.name ?? "_"}:${e.id}>` : (e.name ?? null)
const roleIds = (x: unknown) => ((x as { roles?: string[] } | null)?.roles ?? []) as string[]

type Channel = { id: string; type: ChannelType; guild_id?: string } & Partial<Omit<APIGuildForumChannel, "type">> &
  Partial<Omit<APIThreadChannel, "type">> &
  Partial<Omit<APIGuildVoiceChannel, "type">>
type Member = APIGuildMember & { guild_id?: string }
type Message = APIMessage & { guild_id?: string }
type Guild = APIGuild & Partial<GatewayGuildCreateDispatchData>

export const automodRule = {
  id: (i: APIAutoModerationRule) => i.id,
  name: (i: APIAutoModerationRule) => i.name,
  authorID: (i: APIAutoModerationRule) => i.creator_id,
  enabled: (i: APIAutoModerationRule) => i.enabled,
  eventType: (i: APIAutoModerationRule) => named(AutoModerationRuleEventType, i.event_type),
  triggerType: (i: APIAutoModerationRule) => named(AutoModerationRuleTriggerType, i.trigger_type),
  triggerMetadata: (i: APIAutoModerationRule) => i.trigger_metadata,
  exemptRoles: (i: APIAutoModerationRule, sep?: string) => list(i.exempt_roles, sep),
  exemptChannels: (i: APIAutoModerationRule, sep?: string) => list(i.exempt_channels, sep),
  actions: (i: APIAutoModerationRule) => i.actions,
  keywordFilter: (i: APIAutoModerationRule, sep?: string) => list(i.trigger_metadata.keyword_filter, sep),
  regexPatterns: (i: APIAutoModerationRule, sep?: string) => list(i.trigger_metadata.regex_patterns, sep),
  presets: (i: APIAutoModerationRule, sep?: string) =>
    list(
      i.trigger_metadata.presets?.map((p) => named(AutoModerationRuleKeywordPresetType, p)),
      sep,
    ),
  allowList: (i: APIAutoModerationRule, sep?: string) => list(i.trigger_metadata.allow_list, sep),
  mentionTotalLimit: (i: APIAutoModerationRule) => i.trigger_metadata.mention_total_limit,
  mentionRaidProtectionEnabled: (i: APIAutoModerationRule) => i.trigger_metadata.mention_raid_protection_enabled,
}

export const channel = {
  id: (i: Channel) => i.id,
  name: (i: Channel) => i.name,
  type: (i: Channel) => named(ChannelType, i.type),
  topic: (i: Channel) => i.topic,
  bitrate: (i: Channel) => i.bitrate,
  members: () => null,
  timestamp: (i: Channel) => snowflakeTime(i.id),
  url: (i: Channel) => `https://discord.com/channels/${i.guild_id ?? "@me"}/${i.id}`,
  nsfw: (i: Channel) => i.nsfw,
  flags: (i: Channel, sep?: string) => list(flagNames(i.flags, ChannelFlags), sep),
  parentID: (i: Channel) => i.parent_id,
  position: (i: Channel) => i.position,
  rawPosition: (i: Channel) => i.position,
  slowmode: (i: Channel) => i.rate_limit_per_user,
  appliedTags: (i: Channel, sep?: string) => list(i.applied_tags, sep),
  availableTags: (i: Channel, sep?: string) =>
    list(
      i.available_tags?.map((t) => t.name),
      sep,
    ),
  archived: (i: Channel) => i.thread_metadata?.archived,
  locked: (i: Channel) => i.thread_metadata?.locked,
  deletable: () => null,
  manageable: () => null,
  lastMessageID: (i: Channel) => i.last_message_id,
  lastPinTimestamp: (i: Channel) => ms(i.last_pin_timestamp),
}

export const emoji = {
  guildID: (i: APIEmoji & { guild_id?: string }) => i.guild_id,
  name: (i: APIEmoji) => i.name,
  id: (i: APIEmoji) => i.id,
  authorID: (i: APIEmoji) => i.user?.id,
  identifier: (i: APIEmoji) => (i.id ? `${i.animated ? "a:" : ""}${i.name}:${i.id}` : i.name),
  requiresColons: (i: APIEmoji) => i.require_colons,
  roles: (i: APIEmoji, sep?: string) => list(i.roles, sep),
  managed: (i: APIEmoji) => i.managed,
  timestamp: (i: APIEmoji) => (i.id ? snowflakeTime(i.id) : null),
  animated: (i: APIEmoji) => i.animated ?? false,
  url: (i: APIEmoji) => (i.id ? `${CDN}/emojis/${i.id}.${i.animated ? "gif" : "png"}` : null),
  format: (i: APIEmoji) => emojiText(i),
}

const entitlementActive = (i: APIEntitlement) => !i.deleted && (!i.ends_at || Date.parse(i.ends_at) > Date.now())

export const entitlement = {
  userID: (i: APIEntitlement) => i.user_id,
  consumed: (i: APIEntitlement) => i.consumed ?? false,
  guildId: (i: APIEntitlement) => i.guild_id,
  id: (i: APIEntitlement) => i.id,
  skuID: (i: APIEntitlement) => i.sku_id,
  type: (i: APIEntitlement) => named(EntitlementType, i.type),
  endTimestamp: (i: APIEntitlement) => ms(i.ends_at),
  startTimestamp: (i: APIEntitlement) => ms(i.starts_at),
  active: entitlementActive,
  test: (i: APIEntitlement) => !i.starts_at,
  guildSubscription: (i: APIEntitlement) => !!i.guild_id,
  userSubscription: (i: APIEntitlement) => !i.guild_id,
}

export const guild = {
  id: (i: Guild) => i.id,
  ownerID: (i: Guild) => i.owner_id,
  name: (i: Guild) => i.name,
  nameAcronym: (i: Guild) =>
    i.name
      .replace(/'s /g, " ")
      .replace(/\w+/g, (w) => w[0] ?? "")
      .replace(/\s/g, ""),
  description: (i: Guild) => i.description,
  timestamp: (i: Guild) => snowflakeTime(i.id),
  features: (i: Guild, sep?: string) => list(i.features, sep),
  icon: (i: Guild) => image(`icons/${i.id}`, i.icon),
  banner: (i: Guild) => image(`banners/${i.id}`, i.banner),
  splash: (i: Guild) => image(`splashes/${i.id}`, i.splash),
  discoverySplash: (i: Guild) => image(`discovery-splashes/${i.id}`, i.discovery_splash),
  afkTimeout: (i: Guild) => i.afk_timeout,
  afkChannelID: (i: Guild) => i.afk_channel_id,
  systemChannelID: (i: Guild) => i.system_channel_id,
  systemChannelFlags: (i: Guild, sep?: string) => list(flagNames(i.system_channel_flags, GuildSystemChannelFlags), sep),
  publicUpdatesChannelID: (i: Guild) => i.public_updates_channel_id,
  safetyAlertsChannelID: (i: Guild) => i.safety_alerts_channel_id,
  rulesChannelID: (i: Guild) => i.rules_channel_id,
  widgetChannelID: (i: Guild) => i.widget_channel_id,
  widgetEnabled: (i: Guild) => i.widget_enabled,
  bans: () => null,
  roles: (i: Guild, sep?: string) =>
    list(
      i.roles?.map((r) => r.id),
      sep,
    ),
  emojis: (i: Guild, sep?: string) =>
    list(
      i.emojis?.map((e) => e.id),
      sep,
    ),
  stickers: (i: Guild, sep?: string) =>
    list(
      i.stickers?.map((s) => s.id),
      sep,
    ),
  channels: (i: Guild, sep: string | undefined, env: Env) =>
    list(
      i.channels?.map((c) => c.id) ??
        [...env.client.cache.channels.values()].filter((c) => c.guild_id === i.id).map((c) => c.id),
      sep,
    ),
  soundboardSounds: (i: Guild, sep?: string) =>
    list(
      i.soundboard_sounds?.map((s) => s.sound_id),
      sep,
    ),
  autoModerationRules: () => null,
  memberCount: (i: Guild) => i.member_count ?? i.approximate_member_count,
  boostCount: (i: Guild) => i.premium_subscription_count,
  boostLevel: (i: Guild) => i.premium_tier,
  mfaLevel: (i: Guild) => named(GuildMFALevel, i.mfa_level),
  nsfwLevel: (i: Guild) => named(GuildNSFWLevel, i.nsfw_level),
  verificationLevel: (i: Guild) => named(GuildVerificationLevel, i.verification_level),
  preferredLocale: (i: Guild) => i.preferred_locale,
  large: (i: Guild) => i.large,
  verified: (i: Guild) => i.features.includes("VERIFIED" as never),
  partnered: (i: Guild) => i.features.includes("PARTNERED" as never),
  maximumMembers: (i: Guild) => i.max_members,
  maximumStageBitrate: () => null,
  approximateMemberCount: (i: Guild) => i.approximate_member_count,
  approximatePresenceCount: (i: Guild) => i.approximate_presence_count,
}

type Invite = Partial<GatewayInviteCreateDispatchData> & {
  code: string
  type?: InviteType
  guild?: { id: string }
  channel?: { id: string } | null
  approximate_member_count?: number
  approximate_presence_count?: number
  expires_at?: string | null
}

export const invite = {
  authorID: (i: Invite) => i.inviter?.id,
  channelID: (i: Invite) => i.channel_id ?? i.channel?.id,
  guildID: (i: Invite) => i.guild_id ?? i.guild?.id,
  uses: (i: Invite) => i.uses,
  maxUses: (i: Invite) => i.max_uses,
  maxAge: (i: Invite) => i.max_age,
  timestamp: (i: Invite) => ms(i.created_at),
  code: (i: Invite) => i.code,
  url: (i: Invite) => `https://discord.gg/${i.code}`,
  type: (i: Invite) => named(InviteType, i.type),
  expiresTimestamp: (i: Invite) =>
    i.expires_at
      ? Date.parse(i.expires_at)
      : i.created_at && i.max_age
        ? Date.parse(i.created_at) + i.max_age * 1000
        : null,
  temporary: (i: Invite) => i.temporary,
  deletable: () => null,
  memberCount: (i: Invite) => i.approximate_member_count,
  presenceCount: (i: Invite) => i.approximate_presence_count,
  targetType: (i: Invite) => named(InviteTargetType, i.target_type),
  targetUser: (i: Invite) => i.target_user?.id,
}

const memberRoles = (x: unknown, env: Env) => {
  const m = x as Member
  return env.client.cache.guilds
    .get(m.guild_id ?? "")
    ?.roles.filter((r) => m.roles.includes(r.id))
    .sort((a, b) => b.position - a.position)
}

export const member = {
  nickname: (i: Member) => i.nick,
  displayName: (i: Member) => i.nick ?? i.user?.global_name ?? i.user?.username,
  displayColor: (i: Member, _: string | undefined, env: Env) =>
    hex(memberRoles(i, env)?.find((r) => r.color)?.color ?? 0),
  roles: (i: Member, sep?: string) => list(i.roles, sep),
  flags: (i: Member, sep?: string) => list(flagNames(i.flags, GuildMemberFlags), sep),
  mention: (i: Member) => (i.user ? `<@${i.user.id}>` : null),
  avatar: (i: Member) =>
    i.user ? (i.avatar ? image(`guilds/${i.guild_id}/users/${i.user.id}/avatars`, i.avatar) : avatarURL(i.user)) : null,
  banner: (i: Member) =>
    i.user
      ? (image(`guilds/${i.guild_id}/users/${i.user.id}/banners`, i.banner) ??
        image(`banners/${i.user.id}`, i.user.banner))
      : null,
  bannable: () => false,
  kickable: () => false,
  guildID: (i: Member) => i.guild_id,
  id: (i: Member) => i.user?.id,
  manageable: () => false,
  moderatable: () => false,
  timeout: (i: Member) => (ms(i.communication_disabled_until) ?? 0) > Date.now(),
  timedOutUntil: (i: Member) => {
    const t = ms(i.communication_disabled_until) ?? 0
    return t > Date.now() ? t : 0
  },
  status: () => null,
  addedRoles: (_: Member, sep: string | undefined, env: Env) =>
    list(
      roleIds(env.now).filter((r) => !roleIds(env.old).includes(r)),
      sep,
    ),
  roleCount: (i: Member) => i.roles.length,
  removedRoles: (_: Member, sep: string | undefined, env: Env) =>
    list(
      roleIds(env.old).filter((r) => !roleIds(env.now).includes(r)),
      sep,
    ),
  platform: () => null,
  timestamp: (i: Member) => ms(i.joined_at),
  boosting: (i: Member) => i.premium_since != null,
  boostingSince: (i: Member) => ms(i.premium_since) ?? 0,
  permissions: (i: Member, sep: string | undefined, env: Env) => {
    const g = env.client.cache.guilds.get(i.guild_id ?? "")
    if (!g) return null
    const bits = [g.id, ...i.roles].reduce(
      (acc, id) => acc | BigInt(g.roles.find((r) => r.id === id)?.permissions ?? 0),
      0n,
    )
    const all = g.owner_id === i.user?.id || (bits & PermissionFlagsBits.Administrator) !== 0n
    return list(flagNames(all ? -1n : bits, PermissionFlagsBits), sep)
  },
  avatarDecoration: (i: Member) =>
    i.avatar_decoration_data
      ? `${CDN}/avatar-decoration-presets/${i.avatar_decoration_data.asset}.png`
      : i.user?.avatar_decoration_data
        ? `${CDN}/avatar-decoration-presets/${i.user.avatar_decoration_data.asset}.png`
        : null,
}

const SYSTEMLESS = [
  MessageType.Default,
  MessageType.Reply,
  MessageType.ChatInputCommand,
  MessageType.ContextMenuCommand,
]

export const message = {
  id: (i: Message) => i.id,
  content: (i: Message) => i.content,
  type: (i: Message) => named(MessageType, i.type),
  flags: (i: Message, sep?: string) => list(flagNames(i.flags, MessageFlags), sep),
  username: (i: Message) => i.author?.username,
  authorID: (i: Message) => i.author?.id,
  channelID: (i: Message) => i.channel_id,
  threadID: (i: Message) => i.thread?.id,
  guildID: (i: Message) => i.guild_id,
  webhookID: (i: Message) => i.webhook_id,
  interactionID: (i: Message) => i.interaction_metadata?.id,
  interactionType: (i: Message) => named(InteractionType, i.interaction_metadata?.type),
  timestamp: (i: Message) => snowflakeTime(i.id),
  editTimestamp: (i: Message) => ms(i.edited_timestamp),
  hasSnapshots: (i: Message) => !!i.message_snapshots?.length,
  hasThread: (i: Message) => ((i.flags ?? 0) & MessageFlags.HasThread) !== 0,
  hasPoll: (i: Message) => !!i.poll,
  system: (i: Message) => i.type !== undefined && !SYSTEMLESS.includes(i.type),
  pinned: (i: Message) => i.pinned,
  tts: (i: Message) => i.tts,
  url: (i: Message) => `https://discord.com/channels/${i.guild_id ?? "@me"}/${i.channel_id}/${i.id}`,
  attachments: (i: Message, sep?: string) =>
    list(
      i.attachments?.map((a) => a.url),
      sep,
    ),
  stickers: (i: Message, sep?: string) =>
    list(
      i.sticker_items?.map((s) => `${CDN}/stickers/${s.id}.png`),
      sep,
    ),
  embeds: (i: Message) => i.embeds,
  crosspostable: (i: Message, _: string | undefined, env: Env) =>
    i.author?.id === env.client.user?.id &&
    env.client.cache.channels.get(i.channel_id)?.type === ChannelType.GuildAnnouncement &&
    ((i.flags ?? 0) & MessageFlags.Crossposted) === 0 &&
    i.type === MessageType.Default,
  deletable: () => null,
  editable: (i: Message, _: string | undefined, env: Env) => !!i.author && i.author.id === env.client.user?.id,
  pinnable: () => null,
}

export const presence = {
  id: (i: GatewayPresenceUpdateDispatchData) => i.user.id,
  guildID: (i: GatewayPresenceUpdateDispatchData) => i.guild_id,
  status: (i: GatewayPresenceUpdateDispatchData) => i.status,
  platform: (i: GatewayPresenceUpdateDispatchData, sep?: string) => list(Object.keys(i.client_status ?? {}), sep),
}

export const role = {
  id: (i: APIRole) => i.id,
  name: (i: APIRole) => i.name,
  icon: (i: APIRole) => i.icon,
  color: (i: APIRole) => hex(i.colors?.primary_color ?? i.color),
  hoisted: (i: APIRole) => i.hoist,
  managed: (i: APIRole) => i.managed,
  mentionable: (i: APIRole) => i.mentionable,
  rawPosition: (i: APIRole) => i.position,
  position: (i: APIRole) => i.position,
  timestamp: (i: APIRole) => snowflakeTime(i.id),
  permissions: (i: APIRole, sep?: string) => list(flagNames(i.permissions, PermissionFlagsBits), sep),
  tags: (i: APIRole, sep?: string) => list(Object.keys(i.tags ?? {}), sep),
  members: () => null,
  unicodeEmoji: (i: APIRole) => i.unicode_emoji,
  secondaryColor: (i: APIRole) => hex(i.colors?.secondary_color),
  tertiaryColor: (i: APIRole) => hex(i.colors?.tertiary_color),
}

export const scheduledEvent = {
  id: (i: APIGuildScheduledEvent) => i.id,
  userID: (i: APIGuildScheduledEvent) => i.creator_id,
  guildID: (i: APIGuildScheduledEvent) => i.guild_id,
  channelID: (i: APIGuildScheduledEvent) => i.channel_id,
  name: (i: APIGuildScheduledEvent) => i.name,
  userCount: (i: APIGuildScheduledEvent) => i.user_count,
  description: (i: APIGuildScheduledEvent) => i.description,
  startTimestamp: (i: APIGuildScheduledEvent) => ms(i.scheduled_start_time),
  endTimestamp: (i: APIGuildScheduledEvent) => ms(i.scheduled_end_time),
  timestamp: (i: APIGuildScheduledEvent) => snowflakeTime(i.id),
  url: (i: APIGuildScheduledEvent) => `https://discord.com/events/${i.guild_id}/${i.id}`,
  cover: (i: APIGuildScheduledEvent) => image(`guild-events/${i.id}`, i.image),
  entityID: (i: APIGuildScheduledEvent) => i.entity_id,
  location: (i: APIGuildScheduledEvent) => i.entity_metadata?.location,
  entityType: (i: APIGuildScheduledEvent) => named(GuildScheduledEventEntityType, i.entity_type),
  privacyLevel: (i: APIGuildScheduledEvent) => named(GuildScheduledEventPrivacyLevel, i.privacy_level),
  status: (i: APIGuildScheduledEvent) => named(GuildScheduledEventStatus, i.status),
}

export const sound = {
  name: (i: APISoundboardSound) => i.name,
  id: (i: APISoundboardSound) => i.sound_id,
  guildID: (i: APISoundboardSound) => i.guild_id,
  userID: (i: APISoundboardSound) => i.user?.id,
  emoji: (i: APISoundboardSound) => emojiText({ id: i.emoji_id, name: i.emoji_name }),
  volume: (i: APISoundboardSound) => i.volume,
  timestamp: (i: APISoundboardSound) => snowflakeTime(i.sound_id),
  available: (i: APISoundboardSound) => i.available ?? false,
  url: (i: APISoundboardSound) => `${CDN}/soundboard-sounds/${i.sound_id}`,
}

export const stage = {
  channelID: (i: APIStageInstance) => i.channel_id,
  id: (i: APIStageInstance) => i.id,
  topic: (i: APIStageInstance) => i.topic,
  timestamp: (i: APIStageInstance) => snowflakeTime(i.id),
  guildID: (i: APIStageInstance) => i.guild_id,
  privacyLevel: (i: APIStageInstance) => named(StageInstancePrivacyLevel, i.privacy_level),
  eventId: (i: APIStageInstance) => i.guild_scheduled_event_id,
}

export const voiceState = {
  channelID: (i: APIVoiceState) => i.channel_id,
  guildID: (i: APIVoiceState) => i.guild_id,
  authorID: (i: APIVoiceState) => i.user_id,
  deaf: (i: APIVoiceState) => i.deaf || i.self_deaf,
  selfDeaf: (i: APIVoiceState) => i.self_deaf,
  guildDeaf: (i: APIVoiceState) => i.deaf,
  muted: (i: APIVoiceState) => i.mute || i.self_mute,
  selfMuted: (i: APIVoiceState) => i.self_mute,
  guildMuted: (i: APIVoiceState) => i.mute,
  timestamp: (i: APIVoiceState) => (i.channel_id ? snowflakeTime(i.channel_id) : null),
  selfVideo: (i: APIVoiceState) => i.self_video,
  streaming: (i: APIVoiceState) => i.self_stream ?? false,
  suppressed: (i: APIVoiceState) => i.suppress,
}

export const sticker = {
  id: (i: APISticker) => i.id,
  name: (i: APISticker) => i.name,
  guildID: (i: APISticker) => i.guild_id,
  authorID: (i: APISticker) => i.user?.id,
  timestamp: (i: APISticker) => snowflakeTime(i.id),
  url: (i: APISticker) =>
    `${CDN}/stickers/${i.id}.${i.format_type === StickerFormatType.Lottie ? "json" : i.format_type === StickerFormatType.GIF ? "gif" : "png"}`,
  format: (i: APISticker) => named(StickerFormatType, i.format_type),
  available: (i: APISticker) => i.available,
  tags: (i: APISticker) => i.tags,
  sortValue: (i: APISticker) => i.sort_value,
  packID: (i: APISticker) => i.pack_id,
  description: (i: APISticker) => i.description,
}

export const subscription = {
  id: (i: APISubscription) => i.id,
  userID: (i: APISubscription) => i.user_id,
  status: (i: APISubscription) => named(SubscriptionStatus, i.status),
  country: (i: APISubscription) => i.country,
  skuIDs: (i: APISubscription, sep?: string) => list(i.sku_ids, sep),
  renewalSkuIDs: (i: APISubscription, sep?: string) => list(i.renewal_sku_ids, sep),
  entitlementIDs: (i: APISubscription, sep?: string) => list(i.entitlement_ids, sep),
  canceledTimestamp: (i: APISubscription) => ms(i.canceled_at),
  periodEndTimestamp: (i: APISubscription) => ms(i.current_period_end),
  periodStartTimestamp: (i: APISubscription) => ms(i.current_period_start),
}

export const user = {
  id: (i: APIUser) => i.id,
  tag: (i: APIUser) => (i.discriminator && i.discriminator !== "0" ? `${i.username}#${i.discriminator}` : i.username),
  username: (i: APIUser) => i.username,
  displayName: (i: APIUser) => i.global_name ?? i.username,
  globalName: (i: APIUser) => i.global_name,
  discriminator: (i: APIUser) => i.discriminator,
  timestamp: (i: APIUser) => snowflakeTime(i.id),
  bot: (i: APIUser) => i.bot === true,
  badges: (i: APIUser, sep?: string) => list(flagNames(i.public_flags ?? i.flags, UserFlags), sep),
  banner: (i: APIUser) => image(`banners/${i.id}`, i.banner),
  avatar: (i: APIUser) => avatarURL(i),
  avatarDecoration: (i: APIUser) =>
    i.avatar_decoration_data ? `${CDN}/avatar-decoration-presets/${i.avatar_decoration_data.asset}.png` : null,
  defaultAvatar: (i: APIUser) => avatarURL({ ...i, avatar: null }),
  accentColor: (i: APIUser) => hex(i.accent_color),
  dmChannelID: () => null,
  primaryGuildTag: (i: APIUser) => i.primary_guild?.tag,
  primaryGuildBadge: (i: APIUser) =>
    i.primary_guild?.badge && i.primary_guild.identity_guild_id
      ? `${CDN}/guild-tag-badges/${i.primary_guild.identity_guild_id}/${i.primary_guild.badge}.png`
      : null,
  primaryGuildEnabled: (i: APIUser) => i.primary_guild?.identity_enabled,
  primaryGuildID: (i: APIUser) => i.primary_guild?.identity_guild_id,
}

const AUDIT_TARGETS = [
  "Guild",
  "Channel",
  "User",
  "Role",
  "Invite",
  "Webhook",
  "Emoji",
  "Message",
  "Integration",
  "Sticker",
  "GuildScheduledEvent",
  "Thread",
  "ApplicationCommand",
  "Unknown",
  "AutoModeration",
]

const audit = {
  id: (i: APIAuditLogEntry) => i.id,
  targetID: (i: APIAuditLogEntry) => i.target_id,
  timestamp: (i: APIAuditLogEntry) => snowflakeTime(i.id),
  reason: (i: APIAuditLogEntry) => i.reason,
  executorID: (i: APIAuditLogEntry) => i.user_id,
  actionType: (i: APIAuditLogEntry) =>
    String(named(AuditLogEvent, i.action_type)).match(/Create|Delete|Update/)?.[0] ?? "All",
  targetType: (i: APIAuditLogEntry) =>
    i.action_type >= 83 && i.action_type <= 85
      ? "StageInstance"
      : (AUDIT_TARGETS[Math.floor(i.action_type / 10)] ?? "Unknown"),
  action: (i: APIAuditLogEntry) => named(AuditLogEvent, i.action_type),
  changes: (i: APIAuditLogEntry) => i.changes ?? [],
  extra: (i: APIAuditLogEntry) => i.options ?? null,
}

type Bulk = Partial<Message>[]

const bulk = {
  messages: (i: Bulk, sep?: string) =>
    list(
      i.map((m) => m.id),
      sep,
    ),
  contents: (i: Bulk, sep?: string) => list(i.map((m) => m.content).filter(Boolean), sep),
  timestamps: (i: Bulk, sep?: string) =>
    list(
      i.map((m) => (m.id ? snowflakeTime(m.id) : null)),
      sep,
    ),
  attachments: (i: Bulk, sep?: string) =>
    list(
      i.flatMap((m) => m.attachments?.map((a) => a.url) ?? []),
      sep,
    ),
  stickers: (i: Bulk, sep?: string) =>
    list(
      i.flatMap((m) => m.sticker_items?.map((s) => `${CDN}/stickers/${s.id}.png`) ?? []),
      sep,
    ),
  users: (i: Bulk, sep?: string) => list(i.map((m) => m.author?.id).filter(Boolean), sep),
  count: (i: Bulk) => i.length,
}

const effect = {
  emoji: (i: GatewayVoiceChannelEffectSendDispatchData) => emojiText(i.emoji),
  channelID: (i: GatewayVoiceChannelEffectSendDispatchData) => i.channel_id,
  guildID: (i: GatewayVoiceChannelEffectSendDispatchData) => i.guild_id,
  userID: (i: GatewayVoiceChannelEffectSendDispatchData) => i.user_id,
  soundID: (i: GatewayVoiceChannelEffectSendDispatchData) => i.sound_id,
  soundVolume: (i: GatewayVoiceChannelEffectSendDispatchData) => i.sound_volume,
  animationID: (i: GatewayVoiceChannelEffectSendDispatchData) => i.animation_id,
  animationType: (i: GatewayVoiceChannelEffectSendDispatchData) =>
    named(VoiceChannelEffectSendAnimationType, i.animation_type),
}

const voiceServer = {
  guildID: (i: GatewayVoiceServerUpdateDispatchData) => i.guild_id,
  endpoint: (i: GatewayVoiceServerUpdateDispatchData) => i.endpoint,
  token: (i: GatewayVoiceServerUpdateDispatchData) => i.token,
}

export const readProp = (ctx: Ctx, table: Table, prop: string, x: unknown, sep?: string) => {
  const { client, event, old } = discord(ctx)
  if (x == null) return null
  const get = table[prop] as unknown as Getter<unknown>
  return plain(get(x, sep, { client, now: event, old }) ?? null)
}

const nested = (x: unknown) => ((x as { user?: unknown } | undefined)?.user ?? x) as unknown

const getter = (name: string, table: Table, pick: (ctx: Ctx) => unknown) =>
  defineFunction({
    name,
    args: [arg.enum(Object.keys(table)), arg.string().optional()],
    run: (ctx, prop, sep) => readProp(ctx, table, prop, pick(ctx), sep),
  })

const pair = (name: string, table: Table, unwrap: (x: unknown) => unknown = (x) => x) => [
  getter(`$new${name}`, table, (ctx) => unwrap(discord(ctx).event)),
  getter(`$old${name}`, table, (ctx) => unwrap(discord(ctx).old)),
]

const functions: FunctionDef[] = [
  getter("$auditLog", audit, (ctx) => discord(ctx).event),
  defineFunction({
    name: "$bulk",
    brackets: false,
    args: [arg.enum(Object.keys(bulk)), arg.string().optional()],
    run: (ctx, prop, sep) => {
      const { event, old } = discord(ctx)
      const messages =
        (old as Bulk | undefined) ?? ((event as { ids?: string[] } | undefined)?.ids ?? []).map((id) => ({ id }))
      return prop === undefined ? plain(messages) : readProp(ctx, bulk, prop, messages, sep)
    },
  }),
  defineFunction({
    name: "$effect",
    args: [arg.enum(Object.keys(effect))],
    run: (ctx, prop) => readProp(ctx, effect, prop, discord(ctx).event),
  }),
  ...pair("AutomodRule", automodRule),
  ...pair("Channel", channel),
  ...pair("Emoji", emoji),
  ...pair("Entitlement", entitlement),
  ...pair("Guild", guild),
  ...pair("Invite", invite),
  ...pair("Member", member),
  ...pair("Message", message),
  ...pair("Presence", presence),
  getter("$newRole", role, (ctx) => {
    const { event, old } = discord(ctx)
    const e = event as { role?: unknown; role_id?: string } | undefined
    return e?.role ?? (e?.role_id ? old : e)
  }),
  getter("$oldRole", role, (ctx) => discord(ctx).old),
  ...pair("ScheduledEvent", scheduledEvent),
  ...pair("Sound", sound),
  ...pair("Stage", stage),
  ...pair("State", voiceState),
  ...pair("Sticker", sticker),
  ...pair("Subscription", subscription),
  ...pair("User", user, nested),
  defineFunction({
    name: "$voiceServer",
    args: [arg.enum(Object.keys(voiceServer))],
    run: (ctx, prop) => readProp(ctx, voiceServer, prop, discord(ctx).event),
  }),
]

export default defineModule({ name: "state", functions })
