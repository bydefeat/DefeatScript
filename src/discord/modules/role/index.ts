import { type APIRole, PermissionFlagsBits, RoleFlags } from "discord-api-types/v10"
import { arg, defineFunction, defineModule } from "@/core"
import { auditReason, contextGuild, discord } from "@/discord/data"
import { flagNames, hex, ID, join, loadGuild, type Out, ok, PERMS, permBits, rank } from "@/discord/shared/member"
import { count } from "@/discord/shared/message"
import {
  color,
  colorChoice,
  colorOf,
  createRole,
  editable,
  editRole,
  getter,
  holders,
  image,
  loadRole,
  permCheck,
  roleIcon,
  TAGS,
} from "@/discord/shared/role"
import { snowflakeTime } from "@/discord/views"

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
          icon: await image(ctx, icon),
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
          icon: icon ? await image(ctx, icon) : null,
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
        return count(roles, (r) =>
          discord(ctx).client.rest.request(
            "DELETE",
            `/guilds/${guild}/roles/${r}`,
            undefined,
            auditReason(undefined, ctx),
          ),
        )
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
          icon: await image(ctx, icon),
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
      run: async (ctx, g, r, icon) => editRole(ctx, "$editRoleIcon", g, r, { icon: (await image(ctx, icon)) ?? null }),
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
          discord(ctx).client.rest.request(
            "PATCH",
            `/guilds/${contextGuild(ctx, "$editRolePosition", g)}/roles`,
            [{ id: r, position }],
            auditReason(undefined, ctx),
          ),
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
      run: async (ctx, g, r, which) => {
        // no color (0) is #000000, as the role's color property reads; a missing secondary color is empty
        const c = colorOf((await loadRole(ctx, "$roleColor", g, r)).role, which)
        return c == null ? null : (hex(c) ?? "#000000")
      },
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
      // every tag Discord sends counts: bot_id and the other ID tags carry a value, the flag tags are null
      run: async (ctx, g, r, sep) => {
        const tags = Object.keys((await loadRole(ctx, "$roleTags", g, r)).role.tags ?? {}).map((k) => TAGS[k] ?? k)
        return sep === undefined ? tags : tags.join(sep)
      },
    }),
    permCheck("$roleHasPerms", false),
    permCheck("$roleHasAnyPerms", true),
    getter("$roleCreatedAt", (l) => snowflakeTime(l.role.id)),
    getter("$roleEditable", editable),
    getter("$roleHoisted", (l) => l.role.hoist),
    getter("$roleManageable", editable),
    getter("$roleManaged", (l) => l.role.managed),
    getter("$roleMentionable", (l) => l.role.mentionable),
    getter("$roleName", (l) => l.role.name),
    getter("$roleRawData", (l) => l.role as unknown as Out),
    getter("$roleRawPosition", (l) => l.role.position),
    getter("$roleUnicodeEmoji", (l) => l.role.unicode_emoji ?? null),
  ],
})
