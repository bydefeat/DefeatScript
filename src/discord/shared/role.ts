import { Buffer } from "node:buffer"
import { type APIRole, PermissionFlagsBits } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextGuild, discord } from "@/discord/data"
import {
  botOutranks,
  cdn,
  flagNames,
  type Guild,
  hasPerms,
  hex,
  join,
  listMembers,
  loadGuild,
  type Member,
  memberPerms,
  notFound,
  type Out,
  ok,
  PERMS,
  rank,
} from "@/discord/shared/member"
import { parseColor, snowflakeTime } from "@/discord/views"

export type Role = APIRole & {
  colors?: { primary_color: number; secondary_color: number | null; tertiary_color: number | null }
}
export interface Loaded {
  client: DefeatClient
  guild: Guild
  role: Role
}

export const TAGS: Record<string, string> = {
  bot_id: "botId",
  integration_id: "integrationId",
  premium_subscriber: "premiumSubscriberRole",
  subscription_listing_id: "subscriptionListingId",
  available_for_purchase: "availableForPurchase",
  guild_connections: "guildConnections",
}

export const loadRole = async (ctx: Ctx, fn: string, g?: string, id?: string): Promise<Loaded> => {
  const guild = await loadGuild(ctx, fn, g)
  const rid = id || (discord(ctx).event as { role?: APIRole } | undefined)?.role?.id
  const role = guild.roles.find((r) => r.id === rid)
  if (!role) throw notFound(fn, "role", rid)
  return { client: discord(ctx).client, guild, role }
}

export const colorOf = (role: Role, which = "Primary") =>
  role.colors?.[`${which.toLowerCase()}_color` as "primary_color"] ?? (which === "Primary" ? role.color : null)

export const color = (fn: string, text: string | undefined) => {
  if (!text) return undefined
  const c = parseColor(text)
  if (c === undefined) throw new DefeatError(`${fn}: invalid color "${text}"`)
  return c
}

export const image = async (url: string | undefined) => {
  if (!url || url.startsWith("data:")) return url
  const res = await fetch(url)
  if (!res.ok) throw new DefeatError(`Could not fetch image ${url}`)
  const type = res.headers.get("content-type") ?? "image/png"
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`
}

export const roleIcon = (role: Role, size?: number, ext?: string) =>
  role.icon ? cdn(`role-icons/${role.id}`, role.icon, size, ext) : null

export const holders = async (l: Loaded) =>
  (await listMembers(l.client, l.guild.id))
    .filter((m) => l.role.id === l.guild.id || m.roles.includes(l.role.id))
    .map((m) => m.user.id)

export const editable = async (l: Loaded) => {
  const bot = (await l.client.fetchMember(l.guild.id, l.client.user?.id ?? "")) as Member
  return !l.role.managed && hasPerms(memberPerms(l.guild, bot), ["ManageRoles"]) && botOutranks(l.guild, bot, l.role)
}

export const roleProps: Record<string, (l: Loaded, sep?: string) => Out> = {
  id: (l) => l.role.id,
  name: (l) => l.role.name,
  icon: (l) => l.role.icon ?? null,
  color: (l) => hex(colorOf(l.role)) ?? "#000000",
  hoisted: (l) => l.role.hoist,
  managed: (l) => l.role.managed,
  mentionable: (l) => l.role.mentionable,
  rawPosition: (l) => l.role.position,
  position: (l) => rank(l.guild, l.role),
  timestamp: (l) => snowflakeTime(l.role.id),
  permissions: (l, sep) => join(flagNames(PermissionFlagsBits, l.role.permissions), sep),
  tags: (l, sep) =>
    join(
      Object.keys(l.role.tags ?? {}).map((k) => TAGS[k] ?? k),
      sep,
    ),
  members: async (l, sep) => join(await holders(l), sep),
  unicodeEmoji: (l) => l.role.unicode_emoji ?? null,
  secondaryColor: (l) => hex(colorOf(l.role, "Secondary")),
  tertiaryColor: (l) => hex(colorOf(l.role, "Tertiary")),
}

export const getter = (name: string, get: (l: Loaded) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string()],
    run: async (ctx, g, r) => get(await loadRole(ctx, name, g, r)),
  })

export const editRole = (ctx: Ctx, fn: string, g: string, role: string, body: unknown) =>
  ok(discord(ctx).client.rest.request("PATCH", `/guilds/${contextGuild(ctx, fn, g)}/roles/${role}`, body))

export const createRole = async (ctx: Ctx, fn: string, g: string, body: unknown, position?: number) => {
  const { client } = discord(ctx)
  const guild = contextGuild(ctx, fn, g)
  const created = await client.rest.request<APIRole>("POST", `/guilds/${guild}/roles`, body).catch(() => undefined)
  if (created && position)
    await client.rest.request("PATCH", `/guilds/${guild}/roles`, [{ id: created.id, position }]).catch(() => undefined)
  return created?.id
}

export const permCheck = (name: string, any: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.enum(PERMS).rest()],
    run: async (ctx, g, r, perms) => hasPerms(BigInt((await loadRole(ctx, name, g, r)).role.permissions), perms, any),
  })

export const colorChoice = arg.enum(["Primary", "Secondary", "Tertiary"]).optional()
