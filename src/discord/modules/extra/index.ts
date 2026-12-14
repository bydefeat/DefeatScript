import type { APIChannel, APIMessage } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import {
  auditReason,
  contextChannel,
  contextGuild,
  contextMessageId,
  contextUser,
  currentMessage,
  discord,
  outputChannel,
} from "@/discord/data"
import { clearFailure, lastFailure } from "@/discord/failures"
import { cancelSchedule, schedule, scheduled } from "@/discord/schedule"
import { CDN, memberView, plain, snowflakeTime, userView } from "@/discord/views"

const optional = (f: () => string) => {
  try {
    return f()
  } catch {
    return undefined
  }
}

const entity = (name: string, load: (ctx: Ctx, id: string | undefined) => unknown) =>
  defineFunction({
    name,
    args: [arg.string().optional()],
    run: async (ctx, id) => plain(await load(ctx, id || undefined)),
  })

export default defineModule({
  name: "extra",
  functions: [
    defineFunction({
      name: "$schedule",
      args: [arg.string(), arg.string(), arg.source()],
      run: async (ctx, id, duration, code) => {
        await schedule(discord(ctx).client, id, {
          code,
          at: Date.now() + parseDuration(duration),
          channel: optional(() => outputChannel(ctx, "$schedule")),
          guild: optional(() => contextGuild(ctx, "$schedule")),
          user: optional(() => contextUser(ctx, "$schedule")),
        })
      },
    }),
    defineFunction({
      name: "$cancelSchedule",
      args: [arg.string()],
      run: async (ctx, id) => {
        await cancelSchedule(discord(ctx).client, id)
      },
    }),
    defineFunction({
      name: "$scheduleTimeLeft",
      args: [arg.string()],
      run: async (ctx, id) => {
        const entry = await scheduled(discord(ctx).client, id)
        return entry ? Math.max(0, entry.at - Date.now()) : -1
      },
    }),
    defineFunction({ name: "$event", run: (ctx) => plain(discord(ctx).event ?? null) }),
    defineFunction({ name: "$messageData", run: (ctx) => plain(currentMessage(ctx, "$messageData")) }),
    defineFunction({ name: "$authorIsBot", run: (ctx) => currentMessage(ctx, "$authorIsBot").author.bot === true }),
    entity("$user", async (ctx, id) => userView(await discord(ctx).client.fetchUser(contextUser(ctx, "$user", id)))),
    entity("$guild", async (ctx, id) => {
      const guild = await discord(ctx).client.fetchGuild(contextGuild(ctx, "$guild", id))
      return {
        ...guild,
        iconURL: guild.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.png?size=1024` : null,
        createdAt: snowflakeTime(guild.id),
        memberCount: guild.member_count ?? guild.approximate_member_count ?? null,
      }
    }),
    entity("$channel", async (ctx, id) => {
      const channel = await discord(ctx).client.fetchChannel(contextChannel(ctx, "$channel", id))
      return { ...channel, mention: `<#${channel.id}>`, createdAt: snowflakeTime(channel.id) }
    }),
    defineFunction({
      name: "$member",
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, userId, guildId) => {
        const guild = contextGuild(ctx, "$member", guildId)
        const user = contextUser(ctx, "$member", userId)
        return memberView(await discord(ctx).client.fetchMember(guild, user), guild)
      },
    }),
    defineFunction({
      name: "$role",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, roleId, guildId) => {
        const guild = await discord(ctx).client.fetchGuild(contextGuild(ctx, "$role", guildId))
        const role = guild.roles.find((r) => r.id === roleId || r.name === roleId)
        if (!role) throw new DefeatError(`Role "${roleId}" not found`)
        return plain({ ...role, mention: `<@&${role.id}>`, hexColor: `#${role.color.toString(16).padStart(6, "0")}` })
      },
    }),
    defineFunction({ name: "$clientID", run: (ctx) => discord(ctx).client.user?.id ?? null }),
    defineFunction({
      name: "$lastError",
      description:
        "Why the last function that answered false or nothing failed in this run: message (default), status, code or name; empty if none did",
      brackets: false,
      args: [arg.enum(["message", "status", "code", "name"]).optional()],
      run: (_ctx, prop) => {
        const e = lastFailure()
        if (e === undefined) return null
        const error = e as Record<string, unknown> | null
        const value = error?.[prop ?? "message"] ?? (prop ? null : String(e))
        return typeof value === "string" || typeof value === "number" ? value : null
      },
    }),
    defineFunction({ name: "$clearLastError", run: () => void clearFailure() }),
    defineFunction({
      name: "$useChannel",
      args: [arg.string()],
      run: (ctx, id) => {
        discord(ctx).container.channel = id
      },
    }),
    defineFunction({
      name: "$send",
      args: [arg.string()],
      run: async (ctx, content) => {
        const sent = await discord(ctx).client.rest.request<APIMessage>(
          "POST",
          `/channels/${outputChannel(ctx, "$send")}/messages`,
          { content, allowed_mentions: { parse: ["users"] } },
        )
        return sent.id
      },
    }),
    defineFunction({
      name: "$react",
      args: [arg.string().rest()],
      run: async (ctx, emojis) => {
        const { client } = discord(ctx)
        // there is nothing to react to without a message (an interaction, a schedule)
        const message = contextMessageId(ctx)
        if (!message) throw new DefeatError("$react can only be used where there is a message")
        const channel = contextChannel(ctx, "$react")
        for (const emoji of emojis) {
          const e = encodeURIComponent(emoji.replace(/^<a?:/, "").replace(/>$/, ""))
          await client.rest.request("PUT", `/channels/${channel}/messages/${message}/reactions/${e}/@me`)
        }
      },
    }),
    defineFunction({
      name: "$dm",
      args: [arg.string(), arg.string()],
      run: async (ctx, user, content) => {
        const { client } = discord(ctx)
        const channel = await client.rest.request<APIChannel>("POST", "/users/@me/channels", { recipient_id: user })
        const sent = await client.rest.request<APIMessage>("POST", `/channels/${channel.id}/messages`, {
          content,
          allowed_mentions: { parse: ["users"] },
        })
        return sent.id
      },
    }),
    defineFunction({
      name: "$removeRole",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, user, role, reason) => {
        await discord(ctx).client.rest.request(
          "DELETE",
          `/guilds/${contextGuild(ctx, "$removeRole")}/members/${contextUser(ctx, "$removeRole", user)}/roles/${role}`,
          undefined,
          auditReason(reason, ctx),
        )
      },
    }),
  ],
})
