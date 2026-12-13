import { defineFunction, defineModule } from "@/core"
import { contextGuild, discord } from "@/discord/data"

export default defineModule({
  name: "guild",
  functions: [
    defineFunction({ name: "$guildID", run: (ctx) => contextGuild(ctx, "$guildID") }),
    defineFunction({ name: "$guildCount", run: (ctx) => discord(ctx).client.cache.guilds.size }),
  ],
})
