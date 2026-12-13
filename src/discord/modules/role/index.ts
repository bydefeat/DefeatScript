import { arg, defineFunction, defineModule } from "@/core"
import { auditReason, contextGuild, discord } from "@/discord/data"

export default defineModule({
  name: "role",
  functions: [
    defineFunction({
      name: "$addRole",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, user, role, reason) => {
        await discord(ctx).client.rest.request(
          "PUT",
          `/guilds/${contextGuild(ctx, "$addRole")}/members/${user}/roles/${role}`,
          undefined,
          auditReason(reason),
        )
      },
    }),
  ],
})
