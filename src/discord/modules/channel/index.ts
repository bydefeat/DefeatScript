import type { APIMessage } from "discord-api-types/v10"
import { arg, defineFunction, defineModule } from "@/core"
import { contextChannel, discord } from "@/discord/data"

export default defineModule({
  name: "channel",
  functions: [
    defineFunction({ name: "$channelID", run: (ctx) => contextChannel(ctx, "$channelID") }),
    defineFunction({
      name: "$sendMessage",
      args: [arg.string(), arg.string()],
      run: async (ctx, channel, content) => {
        const sent = await discord(ctx).client.rest.request<APIMessage>("POST", `/channels/${channel}/messages`, {
          content,
          allowed_mentions: { parse: ["users"] },
        })
        return sent.id
      },
    }),
  ],
})
