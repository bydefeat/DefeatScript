import type {
  APIAutoModerationAction,
  APIAutoModerationRule,
  APIChannel,
  APIExtendedInvite,
  APIGuild,
  APIGuildMember,
  APIGuildScheduledEvent,
  APIInvite,
  APISoundboardSound,
  APIStageInstance,
  APIWebhook,
  GatewayPresenceUpdate,
} from "discord-api-types/v10"
import type { Ctx, Value } from "@/core"
import type { FileUpload } from "@/discord/container"
import { auditReason, contextGuild, discord } from "@/discord/data"
import { enums } from "@/discord/enums"
import { dataURI } from "@/discord/shared/message"
import { CDN, plain, snowflakeTime } from "@/discord/views"

export type Guild = APIGuild & {
  channels?: APIChannel[]
  members?: APIGuildMember[]
  presences?: GatewayPresenceUpdate[]
  stage_instances?: APIStageInstance[]
  member_count?: number
  approximate_member_count?: number
  approximate_presence_count?: number
  large?: boolean
  unavailable?: boolean
}

export type Props<T> = Record<string, (item: T) => unknown>

export const values = (name: string) => enums[name] as readonly string[]

export const nameAt = (name: string, index: number | null | undefined, offset = 0) =>
  index == null ? null : (values(name)[index - offset] ?? null)

export const indexOf = (name: string, value: string | undefined, offset = 0) =>
  value === undefined ? null : values(name).indexOf(value) + offset

export const guildOf = (ctx: Ctx, fn: string, id?: string): Promise<Guild> =>
  discord(ctx).client.fetchGuild(contextGuild(ctx, fn, id)) as Promise<Guild>

export const request = <T = unknown>(
  ctx: Ctx,
  method: string,
  path: string,
  body?: unknown,
  reason?: string,
  files?: FileUpload[],
) => discord(ctx).client.rest.request<T>(method, path, body, auditReason(reason, ctx), files)

export const ok = (p: Promise<unknown>) =>
  p.then(
    () => true,
    () => false,
  )

export const list = (items: unknown[], sep?: string): Value =>
  sep === undefined ? plain(items) : items.map((x) => (x == null ? "" : String(x))).join(sep)

export const pick = <T>(props: Props<T>, item: T | undefined, prop?: string, sep?: string): Value => {
  if (!item) return null
  if (!prop) return plain(item as unknown)
  const v = props[prop]?.(item)
  return Array.isArray(v) ? list(v, sep) : plain(v ?? null)
}

export const pickAll = <T>(props: Props<T>, items: T[], prop?: string, sep?: string): Value =>
  prop
    ? list(
        items.map((x) => pick(props, x, prop)),
        sep,
      )
    : plain(items as unknown)

export const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)

export const cdn = (path: string, hash: string | null | undefined, size?: number, ext?: string) =>
  hash ? `${CDN}/${path}/${hash}.${ext || (hash.startsWith("a_") ? "gif" : "png")}?size=${size || 2048}` : null

/** An image argument as a data URI, through loadFile's checks: only http(s) unless allowUnsafe (fetch reads file:// too). */
export const image = async (ctx: Ctx, url: string | undefined) => (url ? dataURI(ctx, url) : null)

export const parseDate = (text: string | undefined) => {
  if (!text) return undefined
  const date = new Date(/^\d+$/.test(text) ? Number(text) : text)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

export const InviteProps: Props<Partial<APIExtendedInvite>> = {
  authorID: (i) => i.inviter?.id,
  channelID: (i) => i.channel?.id,
  guildID: (i) => i.guild?.id,
  uses: (i) => i.uses,
  maxUses: (i) => i.max_uses,
  maxAge: (i) => i.max_age,
  timestamp: (i) => time(i.created_at),
  code: (i) => i.code,
  url: (i) => `https://discord.gg/${i.code}`,
  type: (i) => ["Guild", "GroupDM", "Friend"][i.type ?? 0],
  expiresTimestamp: (i) =>
    time(i.expires_at) ?? (i.created_at && i.max_age ? Date.parse(i.created_at) + i.max_age * 1000 : null),
  temporary: (i) => i.temporary,
  deletable: (i) => Boolean(i.guild),
  memberCount: (i) => i.approximate_member_count,
  presenceCount: (i) => i.approximate_presence_count,
  targetType: (i) => (i.target_type ? ["Stream", "EmbeddedApplication"][i.target_type - 1] : null),
  targetUser: (i) => i.target_user?.id,
}

export const ScheduledEventProps: Props<APIGuildScheduledEvent> = {
  id: (e) => e.id,
  userID: (e) => e.creator_id,
  guildID: (e) => e.guild_id,
  channelID: (e) => e.channel_id,
  name: (e) => e.name,
  userCount: (e) => e.user_count,
  description: (e) => e.description,
  startTimestamp: (e) => time(e.scheduled_start_time),
  endTimestamp: (e) => time(e.scheduled_end_time),
  timestamp: (e) => snowflakeTime(e.id),
  url: (e) => `https://discord.com/events/${e.guild_id}/${e.id}`,
  cover: (e) => cdn(`guild-events/${e.id}`, e.image),
  entityID: (e) => e.entity_id,
  location: (e) => e.entity_metadata?.location,
  entityType: (e) => nameAt("GuildScheduledEventEntityType", e.entity_type, 1),
  privacyLevel: (e) => (e.privacy_level === 2 ? "GuildOnly" : e.privacy_level),
  status: (e) => ["Scheduled", "Active", "Completed", "Canceled"][e.status - 1],
}

export const WebhookProps: Props<APIWebhook> = {
  id: (w) => w.id,
  name: (w) => w.name,
  type: (w) => nameAt("WebhookType", w.type, 1),
  avatar: (w) => cdn(`avatars/${w.id}`, w.avatar),
  ownerID: (w) => w.user?.id,
  channelID: (w) => w.channel_id,
  guildID: (w) => w.guild_id,
  sourceChannelID: (w) => w.source_channel?.id,
  sourceGuildID: (w) => w.source_guild?.id,
  timestamp: (w) => snowflakeTime(w.id),
  token: (w) => w.token,
  url: (w) => (w.token ? `https://discord.com/api/webhooks/${w.id}/${w.token}` : null),
}

export const SoundProps: Props<APISoundboardSound> = {
  name: (s) => s.name,
  id: (s) => s.sound_id,
  guildID: (s) => s.guild_id,
  userID: (s) => s.user?.id,
  emoji: (s) => (s.emoji_id ? `<:${s.emoji_name ?? "_"}:${s.emoji_id}>` : s.emoji_name),
  volume: (s) => s.volume,
  timestamp: (s) => snowflakeTime(s.sound_id),
  available: (s) => s.available ?? false,
  url: (s) => `${CDN}/soundboard-sounds/${s.sound_id}`,
}

const TRIGGERS = [1, 3, 4, 5, 6]
export const triggerName = (type: number | undefined) =>
  nameAt("AutoModerationRuleTriggerType", TRIGGERS.indexOf(type ?? 0))
export const triggerValue = (name: string) => TRIGGERS[values("AutoModerationRuleTriggerType").indexOf(name)]

export const AutomodRuleProps: Props<APIAutoModerationRule> = {
  id: (r) => r.id,
  name: (r) => r.name,
  authorID: (r) => r.creator_id,
  enabled: (r) => r.enabled,
  eventType: (r) => nameAt("AutoModerationRuleEventType", r.event_type, 1),
  triggerType: (r) => triggerName(r.trigger_type),
  triggerMetadata: (r) => r.trigger_metadata,
  exemptRoles: (r) => r.exempt_roles,
  exemptChannels: (r) => r.exempt_channels,
  actions: (r) => r.actions,
  keywordFilter: (r) => r.trigger_metadata?.keyword_filter ?? [],
  regexPatterns: (r) => r.trigger_metadata?.regex_patterns ?? [],
  presets: (r) => (r.trigger_metadata?.presets ?? []).map((p) => nameAt("AutoModerationRuleKeywordPresetType", p, 1)),
  allowList: (r) => r.trigger_metadata?.allow_list ?? [],
  mentionTotalLimit: (r) => r.trigger_metadata?.mention_total_limit,
  mentionRaidProtectionEnabled: (r) => r.trigger_metadata?.mention_raid_protection_enabled,
}

export const AutomodActionProps: Props<APIAutoModerationAction> = {
  type: (a) => nameAt("AutoModerationActionType", a.type, 1),
  channelID: (a) => a.metadata?.channel_id,
  durationSeconds: (a) => a.metadata?.duration_seconds,
  customMessage: (a) => a.metadata?.custom_message,
}

export const fetchInvite = (ctx: Ctx, code: string) =>
  request<APIInvite>(ctx, "GET", `/invites/${encodeURIComponent(code)}?with_counts=true&with_expiration=true`)
