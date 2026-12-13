import { arg, defineFunction, defineModule } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { auditReason, contextGuild, discord } from "@/discord/data"

export default defineModule({
  name: "member",
  functions: [
    defineFunction({
      name: "$ban",
      args: [arg.string(), arg.string().optional(), arg.number().optional()],
      run: async (ctx, user, reason, deleteSeconds) => {
        await discord(ctx).client.rest.request(
          "PUT",
          `/guilds/${contextGuild(ctx, "$ban")}/bans/${user}`,
          { delete_message_seconds: deleteSeconds ?? 0 },
          auditReason(reason),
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
          auditReason(reason),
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
          auditReason(reason),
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
          auditReason(reason),
        )
      },
    }),
  ],
})
