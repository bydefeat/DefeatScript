import type { APIMessage } from "discord-api-types/v10"
import { arg, defineFunction, defineModule } from "@/core"
import { contextChannel, currentMessage, discord } from "@/discord/data"

export default defineModule({
  name: "message",
  functions: [
    defineFunction({
      name: "$message",
      args: [arg.number().optional(), arg.number().optional()],
      run: (ctx, index, end) => {
        const args = discord(ctx).args
        if (index === undefined) return args.join(" ")
        return end === undefined ? (args[index] ?? null) : args.slice(index, end).join(" ")
      },
    }),
    defineFunction({ name: "$messageContent", run: (ctx) => currentMessage(ctx, "$messageContent").content }),
    defineFunction({ name: "$messageID", run: (ctx) => currentMessage(ctx, "$messageID").id }),
    defineFunction({
      name: "$reply",
      run: (ctx) => {
        discord(ctx).container.reply = true
      },
    }),
    defineFunction({
      name: "$editMessage",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, messageId, content, channel) => {
        await discord(ctx).client.rest.request<APIMessage>(
          "PATCH",
          `/channels/${contextChannel(ctx, "$editMessage", channel)}/messages/${messageId}`,
          { content, allowed_mentions: { parse: ["users"] } },
        )
      },
    }),
    defineFunction({
      name: "$deleteMessage",
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, messageId, channel) => {
        const { message, client } = discord(ctx)
        await client.rest.request(
          "DELETE",
          `/channels/${contextChannel(ctx, "$deleteMessage", channel)}/messages/${messageId || message?.id}`,
        )
      },
    }),
  ],
})
