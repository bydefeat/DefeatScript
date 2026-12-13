import { defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"

export default defineModule({
  name: "bot",
  functions: [defineFunction({ name: "$ping", run: (ctx) => discord(ctx).client.ping })],
})
