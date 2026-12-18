import { ActivityType, type APIVoiceState, GuildMemberFlags, PermissionFlagsBits } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { auditReason, contextGuild, contextUser, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import {
  activityProps,
  emojiText,
  hasPerms,
  ID,
  type Loaded,
  listMembers,
  loadGuild,
  loadMember,
  type Member,
  memberAvatar,
  memberBanner,
  memberPerms,
  memberProps,
  memberRoles,
  type Out,
  ok,
  PERMS,
  presence,
  voice,
} from "@/discord/shared/member"
import { flagNames, list } from "@/discord/views"

const target = (ctx: Ctx, fn: string, guild?: string, user?: string) =>
  `/guilds/${contextGuild(ctx, fn, guild)}/members/${contextUser(ctx, fn, user)}`

const getter = (name: string, get: (l: Loaded) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string()],
    run: async (ctx, g, u) => get(await loadMember(ctx, name, g, u)),
  })

const listGetter = (name: string, get: (l: Loaded, sep?: string) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string(), arg.string().optional()],
    run: async (ctx, g, u, sep) => get(await loadMember(ctx, name, g, u), sep),
  })

const voiceGetter = (name: string, get: (v: APIVoiceState) => boolean | string | null, fallback: Out = false) =>
  getter(name, (l) => {
    const v = voice(l)
    return v ? get(v) : fallback
  })

const patchMember = (ctx: Ctx, fn: string, g: string, u: string, body: unknown, reason?: string) =>
  ok(discord(ctx).client.rest.request("PATCH", target(ctx, fn, g, u), body, auditReason(reason, ctx)))

const editRoles = (name: string, edit: (current: string[], given: string[]) => string[]) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string().optional().rest()],
    run: async (ctx, g, u, roles) => {
      const given = roles.filter((r): r is string => !!r)
      const member = await discord(ctx)
        .client.fetchMember(contextGuild(ctx, name, g), contextUser(ctx, name, u))
        .catch(failed(undefined))
      return !!member && patchMember(ctx, name, g, u, { roles: [...new Set(edit(member.roles, given))] })
    },
  })

const eachRole = (name: string, method: "PUT" | "DELETE") =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string().optional().rest()],
    run: async (ctx, g, u, roles) => {
      const guild = contextGuild(ctx, name, g)
      const user = contextUser(ctx, name, u)
      const { rest } = discord(ctx).client
      let all = true
      for (const role of new Set(roles.filter((r): r is string => !!r)))
        if (
          !(await ok(
            rest.request(
              method,
              `/guilds/${guild}/members/${user}/roles/${role}`,
              undefined,
              auditReason(undefined, ctx),
            ),
          ))
        )
          all = false
      return all
    },
  })

const hasRoles = (name: string, any: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string().rest()],
    run: async (ctx, g, u, roles) => {
      const { member } = await loadMember(ctx, name, g, u)
      return roles[any ? "some" : "every"]((r) => member.roles.includes(r))
    },
  })

const permCheck = (name: string, any: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.enum(PERMS).rest()],
    run: async (ctx, g, u, perms) => {
      const l = await loadMember(ctx, name, g, u)
      return hasPerms(memberPerms(l.guild, l.member), perms, any)
    },
  })

const customStatus = (l: Loaded) => presence(l)?.activities?.find((a) => a.type === ActivityType.Custom)

export default defineModule({
  name: "member",
  functions: [
    defineFunction({
      name: "$ban",
      args: [arg.string(), arg.string(), arg.string().optional(), arg.number().optional()],
      run: (ctx, g, user, reason, seconds) =>
        ok(
          discord(ctx).client.rest.request(
            "PUT",
            `/guilds/${contextGuild(ctx, "$ban", g)}/bans/${contextUser(ctx, "$ban", user)}`,
            seconds ? { delete_message_seconds: seconds } : {},
            auditReason(reason, ctx),
          ),
        ),
    }),
    defineFunction({
      name: "$bulkBan",
      args: [arg.string(), arg.number().optional(), arg.string().optional(), arg.string().rest()],
      run: async (ctx, g, seconds, reason, users) => {
        const path = `/guilds/${contextGuild(ctx, "$bulkBan", g)}/bulk-ban`
        let count = 0
        for (let i = 0; i < users.length; i += 200) {
          const done = await discord(ctx)
            .client.rest.request<{ banned_users: string[] }>(
              "POST",
              path,
              { user_ids: users.slice(i, i + 200), delete_message_seconds: seconds || undefined },
              auditReason(reason, ctx),
            )
            .catch(failed(undefined))
          count += done?.banned_users.length ?? 0
        }
        return count
      },
    }),
    defineFunction({
      name: "$unban",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, g, user, reason) =>
        ok(
          discord(ctx).client.rest.request(
            "DELETE",
            `/guilds/${contextGuild(ctx, "$unban", g)}/bans/${contextUser(ctx, "$unban", user)}`,
            undefined,
            auditReason(reason, ctx),
          ),
        ),
    }),
    defineFunction({
      name: "$isBanned",
      args: [arg.string(), arg.string()],
      run: (ctx, g, user) =>
        ok(
          discord(ctx).client.rest.request(
            "GET",
            `/guilds/${contextGuild(ctx, "$isBanned", g)}/bans/${contextUser(ctx, "$isBanned", user)}`,
          ),
        ),
    }),
    defineFunction({
      name: "$kick",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, g, u, reason) =>
        ok(discord(ctx).client.rest.request("DELETE", target(ctx, "$kick", g, u), undefined, auditReason(reason, ctx))),
    }),
    defineFunction({
      name: "$timeout",
      args: [arg.string(), arg.string(), arg.string().optional(), arg.string().optional()],
      run: (ctx, g, u, duration, reason) => {
        const ms = duration ? parseDuration(duration) : 0
        const until = ms ? new Date(Date.now() + ms).toISOString() : null
        return patchMember(ctx, "$timeout", g, u, { communication_disabled_until: until }, reason)
      },
    }),
    defineFunction({
      name: "$voiceKick",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, g, u, reason) => patchMember(ctx, "$voiceKick", g, u, { channel_id: null }, reason),
    }),
    defineFunction({
      name: "$voiceMove",
      args: [arg.string(), arg.string(), arg.string().optional(), arg.string().optional()],
      run: (ctx, g, u, channel, reason) =>
        patchMember(ctx, "$voiceMove", g, u, { channel_id: channel ?? null }, reason),
    }),
    defineFunction({
      name: "$memberSetNickname",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, g, u, nick) => {
        const self = contextUser(ctx, "$memberSetNickname", u) === discord(ctx).client.user?.id
        return patchMember(ctx, "$memberSetNickname", g, self ? "@me" : u, { nick: nick ?? null })
      },
    }),
    eachRole("$memberAddRoles", "PUT"),
    eachRole("$memberRemoveRoles", "DELETE"),
    editRoles("$memberSetRoles", (_, given) => given),
    hasRoles("$hasRoles", false),
    hasRoles("$hasAnyRole", true),
    permCheck("$hasPerms", false),
    permCheck("$hasAnyPerms", true),
    defineFunction({
      name: "$pruneMembers",
      args: [
        arg.string(),
        arg.number().optional(),
        arg.bool().optional(),
        arg.string().optional(),
        arg.string().optional().rest(),
      ],
      run: async (ctx, g, days, dry, reason, roles) => {
        const guild = contextGuild(ctx, "$pruneMembers", g)
        const include = roles.filter(Boolean)
        const query = new URLSearchParams({ days: String(days || 7) })
        if (include.length) query.set("include_roles", include.join(","))
        const request = dry
          ? discord(ctx).client.rest.request<{ pruned: number }>("GET", `/guilds/${guild}/prune?${query}`)
          : discord(ctx).client.rest.request<{ pruned: number }>(
              "POST",
              `/guilds/${guild}/prune`,
              { days: days || 7, compute_prune_count: true, include_roles: include },
              auditReason(reason, ctx),
            )
        return request.then((r) => r.pruned, failed(undefined))
      },
    }),
    defineFunction({
      name: "$fetchMembers",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, g, u) => {
        const { client } = discord(ctx)
        const guild = contextGuild(ctx, "$fetchMembers", g)
        await (u ? client.fetchMember(guild, u) : listMembers(client, guild))
      },
    }),
    defineFunction({
      name: "$memberExists",
      args: [arg.string(), arg.string()],
      run: async (ctx, g, id) =>
        ID.test(id) && ok(discord(ctx).client.fetchMember(contextGuild(ctx, "$memberExists", g), id)),
    }),
    defineFunction({
      name: "$memberBotRoleID",
      args: [arg.string(), arg.string()],
      run: async (ctx, g, u) => {
        const guild = await loadGuild(ctx, "$memberBotRoleID", g)
        const id = contextUser(ctx, "$memberBotRoleID", u)
        return guild.roles.find((r) => r.tags?.bot_id === id)?.id ?? null
      },
    }),
    defineFunction({
      name: "$randomMemberID",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, g) => {
        const members = await listMembers(discord(ctx).client, contextGuild(ctx, "$randomMemberID", g))
        return members[Math.floor(Math.random() * members.length)]?.user.id ?? null
      },
    }),
    defineFunction({
      name: "$memberJoinPosition",
      brackets: false,
      args: [arg.string(), arg.string()],
      run: async (ctx, g, u) => {
        const id = contextUser(ctx, "$memberJoinPosition", u)
        const members = await listMembers(discord(ctx).client, contextGuild(ctx, "$memberJoinPosition", g))
        const time = (m: Member) => Date.parse(m.joined_at ?? "")
        return members.sort((a, b) => time(a) - time(b)).findIndex((m) => m.user.id === id) + 1
      },
    }),
    defineFunction({
      name: "$memberAvatar",
      brackets: false,
      args: [arg.string(), arg.string(), arg.number().optional(), arg.string().optional()],
      run: async (ctx, g, u, size, ext) =>
        memberAvatar(await loadMember(ctx, "$memberAvatar", g, u), size || 2048, ext),
    }),
    defineFunction({
      name: "$memberBanner",
      brackets: false,
      args: [arg.string(), arg.string(), arg.number().optional(), arg.string().optional()],
      run: async (ctx, g, u, size, ext) => {
        const l = await loadMember(ctx, "$memberBanner", g, u)
        if (!memberBanner(l) && l.member.user.banner === undefined)
          l.member.user = await l.client.rest.request("GET", `/users/${l.member.user.id}`)
        return memberBanner(l, size || 2048, ext)
      },
    }),
    defineFunction({
      name: "$memberActivity",
      brackets: false,
      args: [arg.string(), arg.string(), arg.enum(Object.keys(activityProps)).optional(), arg.string().optional()],
      run: async (ctx, g, u, prop, sep) => {
        const activities = presence(await loadMember(ctx, "$memberActivity", g, u))?.activities
        return list(
          activities?.map((a) => (prop ? activityProps[prop]?.(a, sep) : a.name)),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$memberCustomStatus",
      brackets: false,
      args: [arg.string(), arg.string(), arg.enum(["state", "emoji"]).optional()],
      run: async (ctx, g, u, type) => {
        const status = customStatus(await loadMember(ctx, "$memberCustomStatus", g, u))
        if (!status) return null
        return type === "emoji" ? emojiText(status.emoji) : (status.state ?? null)
      },
    }),
    defineFunction({
      name: "$memberPerms",
      brackets: false,
      args: [arg.string(), arg.string(), arg.string().optional(), arg.bool().optional()],
      run: async (ctx, g, u, sep, int) => {
        const l = await loadMember(ctx, "$memberPerms", g, u)
        const bits = memberPerms(l.guild, l.member)
        return int ? bits : list(flagNames(PermissionFlagsBits, bits), sep)
      },
    }),
    listGetter("$memberFlags", (l, sep) => list(flagNames(GuildMemberFlags, l.member.flags), sep)),
    listGetter("$memberRoles", (l, sep) => list(l.member.roles, sep)),
    listGetter("$platform", (l, sep) => memberProps.platform?.(l, sep)),
    getter("$memberRawData", (l) => l.member as unknown as Out),
    getter("$memberHighestRoleID", (l) => memberRoles(l.guild, l.member).at(-1)?.id ?? l.guild.id),
    getter(
      "$memberLowestRoleID",
      (l) => memberRoles(l.guild, l.member).find((r) => r.id !== l.guild.id)?.id ?? l.guild.id,
    ),
    getter("$isVerified", (l) => !l.member.pending),
    voiceGetter("$isDeaf", (v) => v.deaf || v.self_deaf),
    voiceGetter("$isMuted", (v) => v.mute || v.self_mute),
    voiceGetter("$isGuildDeaf", (v) => v.deaf),
    voiceGetter("$isGuildMuted", (v) => v.mute),
    voiceGetter("$isSelfDeaf", (v) => v.self_deaf),
    voiceGetter("$isSelfMuted", (v) => v.self_mute),
    voiceGetter("$voiceID", (v) => v.channel_id, null),
    ...(
      [
        ["$isBannable", "bannable"],
        ["$isKickable", "kickable"],
        ["$isManageable", "manageable"],
        ["$isModeratable", "moderatable"],
        ["$isBoosting", "boosting"],
        ["$isTimedOut", "timeout"],
        ["$memberAvatarDecoration", "avatarDecoration"],
        ["$memberBoostingSince", "boostingSince"],
        ["$memberDisplayColor", "displayColor"],
        ["$memberDisplayName", "displayName"],
        ["$memberJoinedAt", "timestamp"],
        ["$memberTimeoutDuration", "timedOutUntil"],
        ["$nickname", "nickname"],
        ["$status", "status"],
      ] as const
    ).map(([name, prop]) => getter(name, (l) => memberProps[prop]?.(l))),
  ],
})
