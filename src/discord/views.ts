import type { APIGuildMember, APIUser } from "discord-api-types/v10"
import type { Value } from "@/core"
import { NAMED_COLORS, parseRGBA } from "@/core/stdlib/color"

export const CDN = "https://cdn.discordapp.com"
const EPOCH = 1420070400000n

export const snowflakeTime = (id: string) => Number((BigInt(id) >> 22n) + EPOCH)

export const plain = (v: unknown) => v as Value

export const list = (a: readonly unknown[] | null | undefined, sep?: string): Value =>
  a == null ? null : sep === undefined ? plain(a) : a.join(sep)

export const flagNames = (flags: object, value: number | bigint | string | null | undefined) =>
  Object.entries(flags)
    .filter(([k, v]) => Number.isNaN(Number(k)) && BigInt(v) !== 0n && (BigInt(value ?? 0) & BigInt(v)) === BigInt(v))
    .map(([k]) => k)

export const avatarURL = (u: APIUser) =>
  u.avatar
    ? `${CDN}/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=1024`
    : `${CDN}/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`

export const userView = (u: APIUser) =>
  plain({
    ...u,
    mention: `<@${u.id}>`,
    tag: u.discriminator && u.discriminator !== "0" ? `${u.username}#${u.discriminator}` : u.username,
    displayName: u.global_name ?? u.username,
    avatarURL: avatarURL(u),
    createdAt: snowflakeTime(u.id),
    bot: u.bot === true,
  })

export const memberView = (m: APIGuildMember, guildId: string) =>
  plain({
    ...m,
    guild_id: guildId,
    id: m.user?.id ?? null,
    user: m.user ? userView(m.user) : null,
    displayName: m.nick ?? m.user?.global_name ?? m.user?.username ?? null,
    mention: m.user ? `<@${m.user.id}>` : null,
    joinedAt: Date.parse(m.joined_at ?? ""),
  })

export const colorNames = Object.keys(NAMED_COLORS)

export const parseColor = (text: string): number | undefined => {
  const c = parseRGBA(text)
  return c && (c[0] << 16) | (c[1] << 8) | c[2]
}
