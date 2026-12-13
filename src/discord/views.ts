import type { APIGuildMember, APIUser } from "discord-api-types/v10"
import type { Value } from "@/core"

export const CDN = "https://cdn.discordapp.com"
const EPOCH = 1420070400000n

export const snowflakeTime = (id: string) => Number((BigInt(id) >> 22n) + EPOCH)

export const plain = (v: unknown) => v as Value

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

const NAMED_COLORS: Record<string, number> = {
  Default: 0x000000,
  White: 0xffffff,
  Aqua: 0x1abc9c,
  Green: 0x57f287,
  Blue: 0x3498db,
  Yellow: 0xfee75c,
  Purple: 0x9b59b6,
  LuminousVividPink: 0xe91e63,
  Fuchsia: 0xeb459e,
  Gold: 0xf1c40f,
  Orange: 0xe67e22,
  Red: 0xed4245,
  Grey: 0x95a5a6,
  Navy: 0x34495e,
  DarkAqua: 0x11806a,
  DarkGreen: 0x1f8b4c,
  DarkBlue: 0x206694,
  DarkPurple: 0x71368a,
  DarkVividPink: 0xad1457,
  DarkGold: 0xc27c0e,
  DarkOrange: 0xa84300,
  DarkRed: 0x992d22,
  DarkGrey: 0x979c9f,
  DarkerGrey: 0x7f8c8d,
  LightGrey: 0xbcc0c0,
  DarkNavy: 0x2c3e50,
  Blurple: 0x5865f2,
  Greyple: 0x99aab5,
  DarkButNotBlack: 0x2c2f33,
  NotQuiteBlack: 0x23272a,
}

export const colorNames = Object.keys(NAMED_COLORS)

export const parseColor = (text: string): number | undefined => {
  const t = text.trim()
  const named = Object.entries(NAMED_COLORS).find(([k]) => k.toLowerCase() === t.toLowerCase())
  if (named) return named[1]
  if (/^#?[0-9a-f]{6}$/i.test(t)) return Number.parseInt(t.replace("#", ""), 16)
  if (/^#?[0-9a-f]{3}$/i.test(t)) return Number.parseInt([...t.replace("#", "")].map((c) => c + c).join(""), 16)
  if (/^\d+$/.test(t) && Number(t) <= 0xffffff) return Number(t)
  return undefined
}
