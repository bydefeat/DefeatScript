import type { APIGuildMember, APIRole, APIWebhook } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, type MaybePromise, then, type Value } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { Container } from "@/discord/container"
import { contextChannel, discord } from "@/discord/data"
import { enums } from "@/discord/enums"
import { CDN, snowflakeTime } from "@/discord/views"

export interface Overwrite {
  id: string
  type: number
  allow: string
  deny: string
}

export interface Tag {
  id: string
  name: string
  moderated: boolean
  emoji_id: string | null
  emoji_name: string | null
}

export interface Ch {
  id: string
  type: number
  guild_id?: string
  name?: string | null
  parent_id?: string | null
  position?: number
  topic?: string | null
  nsfw?: boolean
  bitrate?: number
  user_limit?: number
  rate_limit_per_user?: number
  rtc_region?: string | null
  flags?: number
  permission_overwrites?: Overwrite[]
  applied_tags?: string[]
  available_tags?: Tag[]
  thread_metadata?: { archived: boolean; locked?: boolean }
  owner_id?: string
  total_message_sent?: number
  last_message_id?: string | null
  last_pin_timestamp?: string | null
  default_forum_layout?: number
  default_sort_order?: number | null
  default_auto_archive_duration?: number
  default_thread_rate_limit_per_user?: number
  default_reaction_emoji?: { emoji_id: string | null; emoji_name: string | null } | null
  video_quality_mode?: number
}

export const enumOf = (name: string): readonly string[] => enums[name] ?? []

export const CHANNEL_TYPES: Record<string, number> = {
  GuildText: 0,
  DM: 1,
  GuildVoice: 2,
  GroupDM: 3,
  GuildCategory: 4,
  GuildAnnouncement: 5,
  AnnouncementThread: 10,
  PublicThread: 11,
  PrivateThread: 12,
  GuildStageVoice: 13,
  GuildDirectory: 14,
  GuildForum: 15,
  GuildMedia: 16,
  GuildNews: 5,
  GuildNewsThread: 10,
  GuildPublicThread: 11,
  GuildPrivateThread: 12,
}
export const typeName = (type: number) => Object.keys(CHANNEL_TYPES).find((k) => CHANNEL_TYPES[k] === type)
export const isThread = (c: Ch) => c.type >= 10 && c.type <= 12
export const isVoice = (c: Ch) => c.type === 2 || c.type === 13

export const ARCHIVE: Record<string, number> = { OneHour: 60, OneDay: 1440, ThreeDays: 4320, OneWeek: 10080 }

const BITS: Record<string, number> = {
  CreateInstantInvite: 0,
  KickMembers: 1,
  BanMembers: 2,
  Administrator: 3,
  ManageChannels: 4,
  ManageGuild: 5,
  AddReactions: 6,
  ViewAuditLog: 7,
  PrioritySpeaker: 8,
  Stream: 9,
  ViewChannel: 10,
  SendMessages: 11,
  SendTTSMessages: 12,
  ManageMessages: 13,
  EmbedLinks: 14,
  AttachFiles: 15,
  ReadMessageHistory: 16,
  MentionEveryone: 17,
  UseExternalEmojis: 18,
  ViewGuildInsights: 19,
  Connect: 20,
  Speak: 21,
  MuteMembers: 22,
  DeafenMembers: 23,
  MoveMembers: 24,
  UseVAD: 25,
  ChangeNickname: 26,
  ManageNicknames: 27,
  ManageRoles: 28,
  ManageWebhooks: 29,
  ManageEmojisAndStickers: 30,
  ManageGuildExpressions: 30,
  UseApplicationCommands: 31,
  RequestToSpeak: 32,
  ManageEvents: 33,
  ManageThreads: 34,
  CreatePublicThreads: 35,
  CreatePrivateThreads: 36,
  UseExternalStickers: 37,
  SendMessagesInThreads: 38,
  UseEmbeddedActivities: 39,
  ModerateMembers: 40,
  ViewCreatorMonetizationAnalytics: 41,
  UseSoundboard: 42,
  CreateGuildExpressions: 43,
  CreateEvents: 44,
  UseExternalSounds: 45,
  SendVoiceMessages: 46,
  SetVoiceChannelStatus: 48,
  SendPolls: 49,
  UseExternalApps: 50,
  PinMessages: 51,
  BypassSlowmode: 52,
}
export const bit = (name: string) => 1n << BigInt(BITS[name] ?? 0)
export const bits = (names: readonly string[]) => names.reduce((p, n) => p | bit(n), 0n)
export const permNames = (p: bigint) => Object.keys(BITS).filter((n) => p & bit(n))
const ALL = bits(Object.keys(BITS))

export const list = (items: readonly Value[], sep: string | undefined): Value =>
  sep === undefined ? items : items.join(sep)

export const ok = (p: Promise<unknown>) =>
  p.then(
    () => true,
    () => false,
  )

export const maybe = <T>(p: Promise<T>) => p.catch(() => undefined)

export const isId = (id: string | undefined) => /^\d{16,20}$/.test(id ?? "")

export const channelOf = (ctx: Ctx, fn: string, id?: string): MaybePromise<Ch> => {
  const { client } = discord(ctx)
  const cid = contextChannel(ctx, fn, id)
  const cached = client.cache.channels.get(cid)
  if (cached) return cached as unknown as Ch
  if (!isId(cid)) throw new DefeatError(`${fn}: invalid channel "${cid}"`)
  return client.fetchChannel(cid) as unknown as Promise<Ch>
}

export const getter = (name: string, f: (c: Ch, ctx: Ctx) => MaybePromise<Value | undefined>) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string()],
    run: (ctx, id) => then(channelOf(ctx, name, id), (c) => f(c, ctx)),
  })

export const listGetter = (name: string, f: (c: Ch, ctx: Ctx) => MaybePromise<readonly Value[] | undefined>) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string().optional()],
    run: (ctx, id, sep) =>
      then(channelOf(ctx, name, id), (c) => then(f(c, ctx), (items) => (items ? list(items, sep) : undefined))),
  })

export const guildChannels = async (client: DefeatClient, guild: string): Promise<Ch[]> =>
  client.cache.guilds.has(guild)
    ? ([...client.cache.channels.values()].filter((c) => c.guild_id === guild) as unknown as Ch[])
    : client.rest.request<Ch[]>("GET", `/guilds/${guild}/channels`)

export const parseEmoji = (text: string | undefined) => {
  if (!text) return null
  const custom = text.match(/<a?:(\w+):(\d+)>/) ?? text.match(/^()(\d{16,20})$/)
  return custom ? { id: custom[2] as string, name: null } : { id: null, name: text }
}

export const emojiText = (id: string | null | undefined, name: string | null | undefined) =>
  id ? `<:${name ?? "_"}:${id}>` : (name ?? undefined)

type Guild = { id: string; owner_id: string; roles: APIRole[] }

export const computePerms = (guild: Guild, c: Ch, target: APIRole | APIGuildMember): bigint => {
  const role = "permissions" in target ? target : undefined
  const member = role ? undefined : (target as APIGuildMember)
  if (member?.user?.id === guild.owner_id) return ALL
  const everyone = guild.roles.find((r) => r.id === guild.id)
  const ids = role ? [role.id] : (member?.roles ?? [])
  let p = role ? BigInt(role.permissions) : BigInt(everyone?.permissions ?? 0)
  for (const r of guild.roles) if (!role && ids.includes(r.id)) p |= BigInt(r.permissions)
  if (p & bit("Administrator")) return ALL
  const ow = new Map((c.permission_overwrites ?? []).map((o) => [o.id, o]))
  const apply = (allow: bigint, deny: bigint) => {
    p = (p & ~deny) | allow
  }
  const base = ow.get(guild.id)
  if (base) apply(BigInt(base.allow), BigInt(base.deny))
  let allow = 0n
  let deny = 0n
  for (const id of ids) {
    const o = ow.get(id)
    if (o) {
      allow |= BigInt(o.allow)
      deny |= BigInt(o.deny)
    }
  }
  apply(allow, deny)
  const own = member?.user && ow.get(member.user.id)
  if (own) apply(BigInt(own.allow), BigInt(own.deny))
  return p
}

export const permsOf = async (client: DefeatClient, channel: Ch, id: string): Promise<bigint | undefined> => {
  const c = isThread(channel) && channel.parent_id ? ((await client.fetchChannel(channel.parent_id)) as Ch) : channel
  if (!c.guild_id) return undefined
  const guild = await client.fetchGuild(c.guild_id)
  const target = guild.roles.find((r) => r.id === id) ?? (await maybe(client.fetchMember(guild.id, id)))
  return target ? computePerms(guild, c, target) : undefined
}

export const voiceStates = (client: DefeatClient, c: Ch): string[] => {
  const guild = client.cache.guilds.get(c.guild_id ?? "") as
    | { voice_states?: { channel_id: string | null; user_id: string }[] }
    | undefined
  return (guild?.voice_states ?? []).filter((v) => v.channel_id === c.id).map((v) => v.user_id)
}

export const resetContainer = (ctx: Ctx) => {
  const { container } = discord(ctx)
  Object.assign(container, new Container(), { channel: container.channel })
}

export const toDataURI = async (source: string | undefined): Promise<string | undefined> => {
  if (!source) return undefined
  if (source.startsWith("data:")) return source
  let data: Uint8Array
  if (/^https?:\/\//.test(source)) data = new Uint8Array(await (await fetch(source)).arrayBuffer())
  else data = (await import("node:fs")).readFileSync(source)
  const ext = source.split("?")[0]?.split(".").pop()?.toLowerCase() ?? "png"
  const mime = { mp3: "audio/mpeg", ogg: "audio/ogg", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" }[ext]
  return `data:${mime ?? `image/${ext}`};base64,${Buffer.from(data).toString("base64")}`
}

export const webhookURL = (w: APIWebhook) => (w.token ? `https://discord.com/api/webhooks/${w.id}/${w.token}` : null)

export const webhookProp = (w: APIWebhook, prop: string): Value => {
  const props: Record<string, () => Value | undefined> = {
    id: () => w.id,
    name: () => w.name,
    type: () => enumOf("WebhookType")[w.type - 1],
    avatar: () => (w.avatar ? `${CDN}/avatars/${w.id}/${w.avatar}.png` : null),
    ownerID: () => w.user?.id,
    channelID: () => w.channel_id,
    guildID: () => w.guild_id,
    sourceChannelID: () => w.source_channel?.id,
    sourceGuildID: () => w.source_guild?.id,
    timestamp: () => snowflakeTime(w.id),
    token: () => w.token,
    url: () => webhookURL(w),
  }
  return props[prop]?.() ?? null
}

export const tagProp = (t: Tag, prop: string): Value => {
  if (prop === "emoji") return emojiText(t.emoji_id, t.emoji_name) ?? null
  return (t as unknown as Record<string, Value>)[prop] ?? null
}

export const cachedChannels = (ctx: Ctx) => [...discord(ctx).client.cache.channels.values()] as unknown as Ch[]
