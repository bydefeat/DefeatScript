import type { APIMessage } from "discord-api-types/v10"
import { arg, defineFunction, defineModule } from "@/core"
import { currentMessage, discord } from "@/discord/data"

const field = (name: string, read: (m: APIMessage) => string | boolean | null | undefined) =>
  defineFunction({ name, run: (ctx) => read(currentMessage(ctx, name)) ?? null })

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
    defineFunction({ name: "$argCount", run: (ctx) => discord(ctx).args.length }),
    field("$messageContent", (m) => m.content),
    field("$messageID", (m) => m.id),
    field("$channelID", (m) => m.channel_id),
    field("$guildID", (m) => (m as APIMessage & { guild_id?: string }).guild_id),
    field("$authorID", (m) => m.author.id),
    field("$username", (m) => m.author.username),
    field("$authorIsBot", (m) => m.author.bot === true),
    defineFunction({ name: "$ping", run: (ctx) => discord(ctx).client.ping }),
    defineFunction({
      name: "$reply",
      run: (ctx) => {
        discord(ctx).container.reply = true
      },
    }),
    defineFunction({
      name: "$send",
      args: [arg.string()],
      run: async (ctx, content) => {
        const { client } = discord(ctx)
        const channel = currentMessage(ctx, "$send").channel_id
        const sent = await client.rest.request<APIMessage>("POST", `/channels/${channel}/messages`, {
          content,
          allowed_mentions: { parse: ["users"] },
        })
        return sent.id
      },
    }),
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
