import { arg, defineFunction, defineModule, type Value } from "@/core"
import { auditReason, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { interactionOf } from "@/discord/interactions"
import { list } from "@/discord/views"

export default defineModule({
  name: "command",
  functions: [
    defineFunction({
      name: "$commandName",
      run: (ctx) => discord(ctx).command?.name ?? interactionOf(ctx)?.data?.name ?? null,
    }),
    defineFunction({
      name: "$commandCount",
      brackets: false,
      args: [arg.string().rest()],
      run: (ctx, types) => discord(ctx).client.commands.filter((c) => !types?.length || types.includes(c.type)).length,
    }),
    defineFunction({
      name: "$commandInfo",
      args: [arg.string(), arg.string(), arg.string().optional().rest()],
      run: (ctx, type, name, path) => {
        const found = discord(ctx).client.commands.find(
          (c) => c.type === type && (c.command.name === name || !!c.command.aliases?.includes(name)),
        )
        if (!found) return
        let v: unknown = found.command
        for (const key of path)
          v = v === null || typeof v !== "object" ? undefined : (v as Record<string, unknown>)[key]
        return v as Value | undefined
      },
    }),
    defineFunction({
      name: "$commandNames",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, type, sep) =>
        list(
          discord(ctx)
            .client.commands.filter((c) => c.type === type && c.command.name)
            .map((c) => c.command.name),
          sep,
        ),
    }),
    defineFunction({
      name: "$deleteCommand",
      run: async (ctx) => {
        const { client, message } = discord(ctx)
        if (message)
          await client.rest
            .request(
              "DELETE",
              `/channels/${message.channel_id}/messages/${message.id}`,
              undefined,
              auditReason(undefined, ctx),
            )
            .catch(failed(undefined))
      },
    }),
  ],
})
