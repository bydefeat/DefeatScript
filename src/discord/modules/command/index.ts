import { defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"

export default defineModule({
  name: "command",
  functions: [defineFunction({ name: "$commandName", run: (ctx) => discord(ctx).command?.name ?? null })],
})
