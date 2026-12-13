import type { APIChannel, APIMessage } from "discord-api-types/v10"
import { arg, defineFunction, defineModule } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { contextChannel, contextGuild, discord } from "@/discord/data"

const mentions = { parse: ["users"] }

const withReason = (reason: string | undefined) =>
  reason ? { "X-Audit-Log-Reason": encodeURIComponent(reason) } : undefined

export default defineModule({
  name: "action",
  functions: [
    defineFunction({
      name: "$useChannel",
      args: [arg.string()],
      run: (ctx, id) => {
        discord(ctx).container.channel = id
      },
    }),
    defineFunction({
      name: "$editMessage",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, messageId, content, channel) => {
        await discord(ctx).client.rest.request(
          "PATCH",
          `/channels/${contextChannel(ctx, "$editMessage", channel)}/messages/${messageId}`,
          { content, allowed_mentions: mentions },
        )
      },
    }),
    defineFunction({
      name: "$deleteMessage",
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, messageId, channel) => {
        const { message, client } = discord(ctx)
        const id = messageId || message?.id
        await client.rest.request(
          "DELETE",
          `/channels/${contextChannel(ctx, "$deleteMessage", channel)}/messages/${id}`,
        )
      },
    }),
    defineFunction({
      name: "$react",
      args: [arg.string().rest()],
      run: async (ctx, emojis) => {
        const { message, client } = discord(ctx)
        const channel = contextChannel(ctx, "$react")
        for (const emoji of emojis) {
          const e = encodeURIComponent(emoji.replace(/^<a?:/, "").replace(/>$/, ""))
          await client.rest.request("PUT", `/channels/${channel}/messages/${message?.id}/reactions/${e}/@me`)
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
          allowed_mentions: mentions,
        })
        return sent.id
      },
    }),
    defineFunction({
      name: "$ban",
      args: [arg.string(), arg.string().optional(), arg.number().optional()],
      run: async (ctx, user, reason, deleteSeconds) => {
        await discord(ctx).client.rest.request(
          "PUT",
          `/guilds/${contextGuild(ctx, "$ban")}/bans/${user}`,
          { delete_message_seconds: deleteSeconds ?? 0 },
          withReason(reason),
        )
      },
    }),
    defineFunction({
      name: "$unban",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, user, reason) => {
        await discord(ctx).client.rest.request(
          "DELETE",
          `/guilds/${contextGuild(ctx, "$unban")}/bans/${user}`,
          undefined,
          withReason(reason),
        )
      },
    }),
    defineFunction({
      name: "$kick",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, user, reason) => {
        await discord(ctx).client.rest.request(
          "DELETE",
          `/guilds/${contextGuild(ctx, "$kick")}/members/${user}`,
          undefined,
          withReason(reason),
        )
      },
    }),
    defineFunction({
      name: "$timeout",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, user, duration, reason) => {
        const ms = parseDuration(duration)
        await discord(ctx).client.rest.request(
          "PATCH",
          `/guilds/${contextGuild(ctx, "$timeout")}/members/${user}`,
          { communication_disabled_until: ms ? new Date(Date.now() + ms).toISOString() : null },
          withReason(reason),
        )
      },
    }),
    defineFunction({
      name: "$addRole",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, user, role, reason) => {
        await discord(ctx).client.rest.request(
          "PUT",
          `/guilds/${contextGuild(ctx, "$addRole")}/members/${user}/roles/${role}`,
          undefined,
          withReason(reason),
        )
      },
    }),
    defineFunction({
      name: "$removeRole",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, user, role, reason) => {
        await discord(ctx).client.rest.request(
          "DELETE",
          `/guilds/${contextGuild(ctx, "$removeRole")}/members/${user}/roles/${role}`,
          undefined,
          withReason(reason),
        )
      },
    }),
  ],
})
