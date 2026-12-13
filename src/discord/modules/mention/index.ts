import { arg, defineFunction, defineModule } from "@/core"
import { currentMessage } from "@/discord/data"

export default defineModule({
  name: "mention",
  functions: [
    defineFunction({
      name: "$mentioned",
      args: [arg.number().optional()],
      run: (ctx, index) => currentMessage(ctx, "$mentioned").mentions[index ?? 0]?.id ?? null,
    }),
  ],
})
