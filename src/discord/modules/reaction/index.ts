import type { APIEmoji } from "discord-api-types/v10"
import { type Ctx, defineFunction, defineModule, then } from "@/core"
import { discord } from "@/discord/data"
import { emojiText, eventField, findMessage } from "@/discord/modules/message/util"

const emoji = (ctx: Ctx) => eventField(ctx, "emoji") as APIEmoji | undefined
const field = (name: string, get: (ctx: Ctx) => string | number | null | undefined) =>
  defineFunction({ name, run: (ctx) => get(ctx) ?? undefined })

export default defineModule({
  name: "reaction",
  functions: [
    field("$reactionAuthorID", (ctx) => eventField(ctx, "user_id") as string | undefined),
    field("$reactionMessageID", (ctx) => eventField(ctx, "message_id") as string | undefined),
    field("$reactionEmoji", (ctx) => emojiText(emoji(ctx))),
    field("$reactionEmojiID", (ctx) => emoji(ctx)?.id),
    defineFunction({
      name: "$reactionCount",
      run: (ctx) => {
        const e = emoji(ctx)
        if (!e || !discord(ctx).event) return undefined
        return then(
          findMessage(ctx, "$reactionCount"),
          (m) => m.reactions?.find((r) => (e.id ? r.emoji.id === e.id : r.emoji.name === e.name))?.count ?? 0,
        )
      },
    }),
  ],
})
