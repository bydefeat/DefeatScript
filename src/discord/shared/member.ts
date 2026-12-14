import {
  ActivityFlags,
  ActivityType,
  type APIGuildMember,
  type APIRole,
  type APIUser,
  type APIVoiceState,
  type GatewayActivity,
  type GatewayPresenceUpdate,
  GuildMemberFlags,
  PermissionFlagsBits,
} from "discord-api-types/v10"
import { type Ctx, DefeatError, type MaybePromise, type Value } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextGuild, contextUser, discord } from "@/discord/data"
import { paginate } from "@/discord/shared/paginate"
import { CDN } from "@/discord/views"

export type Guild = Awaited<ReturnType<DefeatClient["fetchGuild"]>> & {
  presences?: GatewayPresenceUpdate[]
  voice_states?: APIVoiceState[]
}
export type Member = APIGuildMember & { user: APIUser }
export type Out = MaybePromise<Value | undefined>

export const ID = /^\d{16,23}$/
export const PERMS = Object.keys(PermissionFlagsBits)
const ALL = Object.values(PermissionFlagsBits).reduce((a, b) => a | b, 0n)
const ADMIN = PermissionFlagsBits.Administrator

export { emojiText, ok } from "@/discord/shared/message"
export const hex = (n: number | null | undefined) => (n ? `#${n.toString(16).padStart(6, "0")}` : null)
export const join = (list: readonly unknown[] | undefined, sep?: string) => list?.join(sep ?? ", ")

export const flagNames = (flags: object, value: number | bigint | string | null | undefined) =>
  Object.entries(flags)
    .filter(([k, v]) => Number.isNaN(Number(k)) && BigInt(v) !== 0n && (BigInt(value ?? 0) & BigInt(v)) === BigInt(v))
    .map(([k]) => k)

export const permBits = (names: readonly (string | undefined)[]) =>
  names.reduce((a, n) => a | (PermissionFlagsBits[n as keyof typeof PermissionFlagsBits] ?? 0n), 0n)

export const hasPerms = (bits: bigint, names: readonly string[], any = false) =>
  (bits & ADMIN) === ADMIN || names[any ? "some" : "every"]((n) => (bits & permBits([n])) === permBits([n]))

export const cdn = (path: string, hash: string, size?: number, ext?: string) =>
  `${CDN}/${path}/${hash}.${ext || (hash.startsWith("a_") ? "gif" : "png")}${size ? `?size=${size}` : ""}`

export const defaultAvatar = (u: APIUser) =>
  `${CDN}/embed/avatars/${!u.discriminator || u.discriminator === "0" ? Number((BigInt(u.id) >> 22n) % 6n) : Number(u.discriminator) % 5}.png`

export const userAvatar = (u: APIUser, size?: number, ext?: string) =>
  u.avatar ? cdn(`avatars/${u.id}`, u.avatar, size, ext) : defaultAvatar(u)

export const decoration = (asset: string | undefined) => (asset ? cdn("avatar-decoration-presets", asset) : null)

export const loadGuild = (ctx: Ctx, fn: string, id?: string) =>
  discord(ctx).client.fetchGuild(contextGuild(ctx, fn, id)) as Promise<Guild>

export const sortRoles = (roles: readonly APIRole[]) =>
  [...roles].sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (BigInt(a.id) > BigInt(b.id) ? -1 : 1))

export const rank = (guild: Guild, role: APIRole | undefined) =>
  role ? sortRoles(guild.roles).findIndex((r) => r.id === role.id) : -1

export const memberRoles = (guild: Guild, member: APIGuildMember) =>
  sortRoles(guild.roles.filter((r) => r.id === guild.id || member.roles.includes(r.id)))

export const memberPerms = (guild: Guild, member: Member) => {
  if (member.user.id === guild.owner_id) return ALL
  const bits = memberRoles(guild, member).reduce((a, r) => a | BigInt(r.permissions ?? 0), 0n)
  return (bits & ADMIN) === ADMIN ? ALL : bits
}

export const botOutranks = (guild: Guild, bot: Member, role: APIRole | undefined) =>
  bot.user.id === guild.owner_id || rank(guild, memberRoles(guild, bot).at(-1)) > rank(guild, role)

export interface Loaded {
  client: DefeatClient
  guild: Guild
  member: Member
  bot: () => Promise<Member>
}

export const loaded = (client: DefeatClient, guild: Guild, member: Member): Loaded => {
  let bot: Promise<Member> | undefined
  const botId = client.user?.id ?? ""
  return {
    client,
    guild,
    member,
    bot: () =>
      (bot ??=
        member.user.id === botId ? Promise.resolve(member) : (client.fetchMember(guild.id, botId) as Promise<Member>)),
  }
}

export const loadMember = async (ctx: Ctx, fn: string, guildId?: string, userId?: string) => {
  const { client } = discord(ctx)
  const g = contextGuild(ctx, fn, guildId)
  const [guild, member] = await Promise.all([
    loadGuild(ctx, fn, g),
    client.fetchMember(g, contextUser(ctx, fn, userId)),
  ])
  return loaded(client, guild, member as Member)
}

/** Every member of a guild, read 1000 at a time (needs the Guild Members intent for more than one page). */
export const listMembers = (client: DefeatClient, guild: string) =>
  paginate<Member>(client.rest, `/guilds/${guild}/members`, 1000, (m) => m.user.id)

export const presence = (l: Loaded) =>
  l.client.cache.raw.guilds.has(l.guild.id)
    ? (l.client.cache.presence(l.guild.id, l.member.user.id) as GatewayPresenceUpdate | undefined)
    : l.guild.presences?.find((p) => p.user.id === l.member.user.id)
export const voice = (l: Loaded) => l.guild.voice_states?.find((v) => v.user_id === l.member.user.id)

const manageable = async (l: Loaded) => {
  const bot = await l.bot()
  const id = l.member.user.id
  return (
    id !== l.guild.owner_id && id !== bot.user.id && botOutranks(l.guild, bot, memberRoles(l.guild, l.member).at(-1))
  )
}

const botCan = (perm: string) => async (l: Loaded) =>
  (await manageable(l)) && hasPerms(memberPerms(l.guild, await l.bot()), [perm])

const until = (m: Member) => {
  const t = Date.parse(m.communication_disabled_until ?? "")
  return t > Date.now() ? t : 0
}

export const memberAvatar = (l: Loaded, size?: number, ext?: string) =>
  l.member.avatar
    ? cdn(`guilds/${l.guild.id}/users/${l.member.user.id}/avatars`, l.member.avatar, size, ext)
    : userAvatar(l.member.user, size, ext)

export const memberBanner = (l: Loaded, size?: number, ext?: string) => {
  const banner = (l.member as { banner?: string | null }).banner
  if (banner) return cdn(`guilds/${l.guild.id}/users/${l.member.user.id}/banners`, banner, size, ext)
  return l.member.user.banner ? cdn(`banners/${l.member.user.id}`, l.member.user.banner, size, ext) : null
}

export const memberProps: Record<string, (l: Loaded, sep?: string) => Out> = {
  nickname: (l) => l.member.nick ?? null,
  displayName: (l) => l.member.nick ?? l.member.user.global_name ?? l.member.user.username,
  displayColor: (l) =>
    hex(
      memberRoles(l.guild, l.member)
        .reverse()
        .find((r) => r.color)?.color,
    ) ?? "#000000",
  roles: (l, sep) => join([...l.member.roles, l.guild.id], sep),
  flags: (l, sep) => join(flagNames(GuildMemberFlags, l.member.flags), sep),
  mention: (l) => `<@${l.member.user.id}>`,
  avatar: (l) => memberAvatar(l),
  banner: (l) => memberBanner(l),
  bannable: botCan("BanMembers"),
  kickable: botCan("KickMembers"),
  guildID: (l) => l.guild.id,
  id: (l) => l.member.user.id,
  manageable,
  moderatable: async (l) =>
    !hasPerms(memberPerms(l.guild, l.member), ["Administrator"]) && (await botCan("ModerateMembers")(l)),
  timeout: (l) => until(l.member) > 0,
  timedOutUntil: (l) => until(l.member),
  status: (l) => presence(l)?.status ?? null,
  addedRoles: () => null,
  roleCount: (l) => l.member.roles.length + 1,
  removedRoles: () => null,
  platform: (l, sep) => join(Object.keys(presence(l)?.client_status ?? {}), sep),
  timestamp: (l) => Date.parse(l.member.joined_at ?? "") || null,
  boosting: (l) => l.member.premium_since != null,
  boostingSince: (l) => Date.parse(l.member.premium_since ?? "") || 0,
  permissions: (l, sep) => join(flagNames(PermissionFlagsBits, memberPerms(l.guild, l.member)), sep),
  avatarDecoration: (l) => decoration((l.member.avatar_decoration_data ?? l.member.user.avatar_decoration_data)?.asset),
}

const asset = (a: GatewayActivity, image: string | undefined) => {
  if (!image) return null
  if (image.startsWith("mp:")) return `https://media.discordapp.net/${image.slice(3)}`
  if (image.startsWith("spotify:")) return `https://i.scdn.co/image/${image.slice(8)}`
  return a.application_id ? cdn(`app-assets/${a.application_id}`, image) : null
}

export const activityProps: Record<string, (a: GatewayActivity, sep?: string) => Value | undefined> = {
  name: (a) => a.name,
  type: (a) => ActivityType[a.type],
  details: (a) => a.details ?? null,
  buttons: (a, sep) =>
    join(
      a.buttons?.map((b) => (typeof b === "string" ? b : b.label)),
      sep,
    ),
  flags: (a, sep) => join(flagNames(ActivityFlags, a.flags), sep),
  timestamp: (a) => a.created_at,
  endTimestamp: (a) => a.timestamps?.end ?? null,
  startTimestamp: (a) => a.timestamps?.start ?? null,
  partyID: (a) => a.party?.id ?? null,
  partySize: (a) => a.party?.size?.[0] ?? null,
  syncID: (a) => a.sync_id ?? null,
  url: (a) => a.url ?? null,
  largeText: (a) => a.assets?.large_text ?? null,
  largeImage: (a) => asset(a, a.assets?.large_image),
  smallText: (a) => a.assets?.small_text ?? null,
  smallImage: (a) => asset(a, a.assets?.small_image),
}

export const notFound = (fn: string, what: string, id: string | undefined) =>
  new DefeatError(`${fn}: ${what} "${id ?? ""}" not found`)
