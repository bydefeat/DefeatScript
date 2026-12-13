import type { APIMessage } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule, type Lazy, type Result, Signal, stringify, then } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { currentMessage, discord } from "@/discord/data"

const KEY = (id: string) => `cd:${id}`

const timeLeft = (ctx: Ctx, id: string) =>
  then(discord(ctx).client.store.get(KEY(id)), (v) => Math.max(0, Number(v ?? 0) - Date.now()))

const apply = (ctx: Ctx, id: string, duration: string, code: Lazy | undefined): Result | Promise<Result> =>
  then(timeLeft(ctx, id), (left): Result | Promise<Result> => {
    if (left > 0) {
      if (!code) return new Signal("stop")
      ctx.scope.set("cooldown", left)
      return then(code(), (r) => (r instanceof Signal ? r : new Signal("return", stringify(r))))
    }
    const ms = parseDuration(duration)
    return then(discord(ctx).client.store.set(KEY(id), Date.now() + ms, ms), () => null)
  })

const commandName = (ctx: Ctx) => discord(ctx).command?.name ?? "event"

const shortcut = (name: string, owner: (m: APIMessage & { guild_id?: string }) => string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.lazy().optional()],
    run: (ctx, duration, code) => apply(ctx, `${commandName(ctx)}_${owner(currentMessage(ctx, name))}`, duration, code),
  })

export default defineModule({
  name: "cooldown",
  functions: [
    defineFunction({
      name: "$cooldown",
      args: [arg.string(), arg.string(), arg.lazy().optional()],
      run: (ctx, id, duration, code) => apply(ctx, id, duration, code),
    }),
    shortcut("$userCooldown", (m) => m.author.id),
    shortcut("$guildCooldown", (m) => m.guild_id ?? m.channel_id),
    shortcut("$channelCooldown", (m) => m.channel_id),
    defineFunction({ name: "$getCooldownTime", args: [arg.string()], run: (ctx, id) => timeLeft(ctx, id) }),
    defineFunction({
      name: "$deleteCooldown",
      args: [arg.string()],
      run: (ctx, id) => discord(ctx).client.store.delete(KEY(id)),
    }),
    defineFunction({ name: "$commandName", run: (ctx) => discord(ctx).command?.name ?? null }),
  ],
})
