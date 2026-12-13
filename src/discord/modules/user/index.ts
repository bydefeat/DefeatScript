import { defineFunction, defineModule } from "@/core"
import { currentMessage } from "@/discord/data"

export default defineModule({
  name: "user",
  functions: [
    defineFunction({ name: "$authorID", run: (ctx) => currentMessage(ctx, "$authorID").author.id }),
    defineFunction({ name: "$username", run: (ctx) => currentMessage(ctx, "$username").author.username }),
  ],
})
