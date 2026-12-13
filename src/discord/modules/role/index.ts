import { Buffer } from "node:buffer"
import { type APIRole, PermissionFlagsBits, RoleFlags } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextGuild, discord } from "@/discord/data"
import {
  botOutranks,
  cdn,
  flagNames,
  type Guild,
  hasPerms,
  hex,
  ID,
  join,
  listMembers,
  loadGuild,
  type Member,
  memberPerms,
  notFound,
  type Out,
  ok,
  PERMS,
  permBits,
  rank,
} from "@/discord/modules/member/shared"
import { parseColor, snowflakeTime } from "@/discord/views"

type Role = APIRole & {
  colors?: { primary_color: number; secondary_color: number | null; tertiary_color: number | null }
}
export interface Loaded {
  client: DefeatClient
  guild: Guild
  role: Role
}

const TAGS: Record<string, string> = {
  bot_id: "botId",
  integration_id: "integrationId",
  premium_subscriber: "premiumSubscriberRole",
  subscription_listing_id: "subscriptionListingId",
  available_for_purchase: "availableForPurchase",
  guild_connections: "guildConnections",
}

const loadRole = async (ctx: Ctx, fn: string, g?: string, id?: string): Promise<Loaded> => {
  const guild = await loadGuild(ctx, fn, g)
  const rid = id || (discord(ctx).event as { role?: APIRole } | undefined)?.role?.id
  const role = guild.roles.find((r) => r.id === rid)
  if (!role) throw notFound(fn, "role", rid)
  return { client: discord(ctx).client, guild, role }
}

const colorOf = (role: Role, which = "Primary") =>
  role.colors?.[`${which.toLowerCase()}_color` as "primary_color"] ?? (which === "Primary" ? role.color : null)

const color = (fn: string, text: string | undefined) => {
  if (!text) return undefined
  const c = parseColor(text)
  if (c === undefined) throw new DefeatError(`${fn}: invalid color "${text}"`)
  return c
}

const image = async (url: string | undefined) => {
  if (!url || url.startsWith("data:")) return url
  const res = await fetch(url)
  if (!res.ok) throw new DefeatError(`Could not fetch image ${url}`)
  const type = res.headers.get("content-type") ?? "image/png"
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`
}

const roleIcon = (role: Role, size?: number, ext?: string) =>
  role.icon ? cdn(`role-icons/${role.id}`, role.icon, size, ext) : null

const holders = async (l: Loaded) =>
  (await listMembers(l.client, l.guild.id))
    .filter((m) => l.role.id === l.guild.id || m.roles.includes(l.role.id))
    .map((m) => m.user.id)

const editable = async (l: Loaded) => {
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

const getter = (name: string, get: (l: Loaded) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string()],
    run: async (ctx, g, r) => get(await loadRole(ctx, name, g, r)),
  })

const editRole = (ctx: Ctx, fn: string, g: string, role: string, body: unknown) =>
  ok(discord(ctx).client.rest.request("PATCH", `/guilds/${contextGuild(ctx, fn, g)}/roles/${role}`, body))

const createRole = async (ctx: Ctx, fn: string, g: string, body: unknown, position?: number) => {
  const { client } = discord(ctx)
  const guild = contextGuild(ctx, fn, g)
  const created = await client.rest.request<APIRole>("POST", `/guilds/${guild}/roles`, body).catch(() => undefined)
  if (created && position)
    await client.rest.request("PATCH", `/guilds/${guild}/roles`, [{ id: created.id, position }]).catch(() => undefined)
  return created?.id
}

const permCheck = (name: string, any: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.enum(PERMS).rest()],
    run: async (ctx, g, r, perms) => hasPerms(BigInt((await loadRole(ctx, name, g, r)).role.permissions), perms, any),
  })

const colorChoice = arg.enum(["Primary", "Secondary", "Tertiary"]).optional()

export default defineModule({
  name: "role",
  functions: [
    defineFunction({
      name: "$addRole",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
        arg.bool().optional(),
        arg.number().optional(),
        arg.enum(PERMS).optional().rest(),
      ],
      run: async (ctx, g, name, c, icon, hoist, mentionable, position, perms) => {
        const primary = color("$addRole", c)
        const body = {
          name,
          colors: primary === undefined ? undefined : { primary_color: primary },
          icon: await image(icon),
          hoist: hoist ?? false,
          mentionable: mentionable ?? false,
          permissions: String(permBits(perms)),
        }
        return createRole(ctx, "$addRole", g, body, position)
      },
    }),
    defineFunction({
      name: "$cloneRole",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, g, r, name) => {
        const { role } = await loadRole(ctx, "$cloneRole", g, r)
        const icon = roleIcon(role)
        return createRole(ctx, "$cloneRole", g, {
          name: name || role.name,
          colors: role.colors ?? { primary_color: role.color },
          icon: icon ? await image(icon) : null,
          hoist: role.hoist,
          mentionable: role.mentionable,
          permissions: role.permissions,
          unicode_emoji: role.unicode_emoji ?? null,
        })
      },
    }),
    defineFunction({
      name: "$deleteRoles",
      args: [arg.string(), arg.string().rest()],
      run: async (ctx, g, roles) => {
        const guild = contextGuild(ctx, "$deleteRoles", g)
        let count = 0
        for (const r of roles)
          if (await ok(discord(ctx).client.rest.request("DELETE", `/guilds/${guild}/roles/${r}`))) count++
        return count
      },
    }),
    defineFunction({
      name: "$editRole",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
        arg.bool().optional(),
        arg.enum(PERMS).optional().rest(),
      ],
      run: async (ctx, g, r, name, c, icon, hoist, mentionable, perms) => {
        const primary = color("$editRole", c)
        const given = perms.filter(Boolean)
        return editRole(ctx, "$editRole", g, r, {
          name: name || undefined,
          colors: primary === undefined ? undefined : { primary_color: primary },
          icon: await image(icon),
          hoist,
          mentionable,
          permissions: given.length ? String(permBits(given)) : undefined,
        })
      },
    }),
    defineFunction({
      name: "$editRoleColors",
      args: [arg.string(), arg.string(), arg.string(), arg.string().optional(), arg.string().optional()],
      run: (ctx, g, r, primary, secondary, tertiary) =>
        editRole(ctx, "$editRoleColors", g, r, {
          colors: {
            primary_color: color("$editRoleColors", primary) ?? 0,
            secondary_color: color("$editRoleColors", secondary) ?? null,
            tertiary_color: color("$editRoleColors", tertiary) ?? null,
          },
        }),
    }),
    defineFunction({
      name: "$editRoleIcon",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, g, r, icon) => editRole(ctx, "$editRoleIcon", g, r, { icon: (await image(icon)) ?? null }),
    }),
    defineFunction({
      name: "$editRoleName",
      args: [arg.string(), arg.string(), arg.string()],
      run: (ctx, g, r, name) => editRole(ctx, "$editRoleName", g, r, { name }),
    }),
    defineFunction({
      name: "$editRolePerms",
      args: [arg.string(), arg.string(), arg.enum(PERMS).optional().rest()],
      run: (ctx, g, r, perms) => editRole(ctx, "$editRolePerms", g, r, { permissions: String(permBits(perms)) }),
    }),
    defineFunction({
      name: "$editRoleUnicodeEmoji",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, g, r, emoji) => editRole(ctx, "$editRoleUnicodeEmoji", g, r, { unicode_emoji: emoji ?? null }),
    }),
    defineFunction({
      name: "$editRolePosition",
      args: [arg.string(), arg.string(), arg.number()],
      run: (ctx, g, r, position) =>
        ok(
          discord(ctx).client.rest.request("PATCH", `/guilds/${contextGuild(ctx, "$editRolePosition", g)}/roles`, [
            { id: r, position },
          ]),
        ),
    }),
    defineFunction({
      name: "$fetchRoles",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, g) => {
        const { client } = discord(ctx)
        const id = contextGuild(ctx, "$fetchRoles", g)
        const roles = await client.rest.request<APIRole[]>("GET", `/guilds/${id}/roles`)
        const cached = client.cache.guilds.get(id)
        if (cached) cached.roles = roles
      },
    }),
    defineFunction({
      name: "$randomRoleID",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, g) => {
        const { roles } = await loadGuild(ctx, "$randomRoleID", g)
        return roles[Math.floor(Math.random() * roles.length)]?.id ?? null
      },
    }),
    defineFunction({
      name: "$roleCount",
      run: (ctx) => [...discord(ctx).client.cache.guilds.values()].reduce((n, g) => n + (g.roles?.length ?? 0), 0),
    }),
    defineFunction({
      name: "$roleExists",
      args: [arg.string(), arg.string()],
      run: async (ctx, g, id) => ID.test(id) && (await loadGuild(ctx, "$roleExists", g)).roles.some((r) => r.id === id),
    }),
    defineFunction({
      name: "$roleID",
      brackets: false,
      args: [arg.string(), arg.string().rest()],
      run: async (ctx, g, names) => {
        if (!names.length) return (discord(ctx).event as { role?: APIRole } | undefined)?.role?.id ?? null
        const name = names.join(";")
        return (await loadGuild(ctx, "$roleID", g)).roles.find((r) => r.name === name)?.id ?? null
      },
    }),
    defineFunction({
      name: "$roleNames",
      brackets: false,
      args: [arg.string(), arg.string()],
      run: async (ctx, g, sep) => {
        const guild = await loadGuild(ctx, "$roleNames", g)
        return join(
          guild.roles.filter((r) => r.id !== guild.id).map((r) => r.name),
          sep || undefined,
        )
      },
    }),
    defineFunction({
      name: "$roleColor",
      brackets: false,
      args: [arg.string(), arg.string(), colorChoice],
      run: async (ctx, g, r, which) => hex(colorOf((await loadRole(ctx, "$roleColor", g, r)).role, which)),
    }),
    defineFunction({
      name: "$roleIntColor",
      brackets: false,
      args: [arg.string(), arg.string(), colorChoice],
      run: async (ctx, g, r, which) => colorOf((await loadRole(ctx, "$roleIntColor", g, r)).role, which) ?? null,
    }),
    defineFunction({
      name: "$roleFlags",
      brackets: false,
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, g, r, sep) =>
        join(flagNames(RoleFlags, (await loadRole(ctx, "$roleFlags", g, r)).role.flags), sep),
    }),
    defineFunction({
      name: "$roleIcon",
      brackets: false,
      args: [arg.string(), arg.string(), arg.number().optional(), arg.string().optional()],
      run: async (ctx, g, r, size, ext) => roleIcon((await loadRole(ctx, "$roleIcon", g, r)).role, size || 2048, ext),
    }),
    defineFunction({
      name: "$roleMembers",
      brackets: false,
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, g, r, sep) => join(await holders(await loadRole(ctx, "$roleMembers", g, r)), sep),
    }),
    defineFunction({
      name: "$rolePerms",
      brackets: false,
      args: [arg.string(), arg.string(), arg.string().optional(), arg.bool().optional()],
      run: async (ctx, g, r, sep, int) => {
        const bits = BigInt((await loadRole(ctx, "$rolePerms", g, r)).role.permissions)
        return int ? bits : join(flagNames(PermissionFlagsBits, bits), sep)
      },
    }),
    defineFunction({
      name: "$rolePosition",
      brackets: false,
      args: [arg.string(), arg.string(), arg.bool().optional()],
      run: async (ctx, g, r, asc) => {
        const { guild, role } = await loadRole(ctx, "$rolePosition", g, r)
        return asc ? guild.roles.length - rank(guild, role) : rank(guild, role)
      },
    }),
    defineFunction({
      name: "$roleTags",
      brackets: false,
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, g, r) =>
        Object.entries((await loadRole(ctx, "$roleTags", g, r)).role.tags ?? {})
          .filter(([, v]) => v === null)
          .map(([k]) => TAGS[k] ?? k),
    }),
    permCheck("$roleHasPerms", false),
    permCheck("$roleHasAnyPerms", true),
    getter("$roleCreatedAt", (l) => snowflakeTime(l.role.id)),
    getter("$roleEditable", editable),
    getter("$roleHoisted", (l) => l.role.hoist),
    getter("$roleManageable", (l) => l.role.managed),
    getter("$roleMentionable", (l) => l.role.mentionable),
    getter("$roleName", (l) => l.role.name),
    getter("$roleRawData", (l) => l.role as unknown as Out),
    getter("$roleRawPosition", (l) => l.role.position),
    getter("$roleUnicodeEmoji", (l) => l.role.unicode_emoji ?? null),
  ],
})
