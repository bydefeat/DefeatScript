import { arg, type Ctx, defineFunction, defineModule, type Lazy, type Result, Signal, stringify, then } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { discord } from "@/discord/data"

const KEY = (id: string) => `cd:${id}`

const timeLeft = (ctx: Ctx, id: string) =>
  then(discord(ctx).client.store.get(KEY(id)), (v) => Math.max(0, Number(v ?? 0) - Date.now()))

const remove = (ctx: Ctx, id: string) => then(discord(ctx).client.store.delete(KEY(id)), () => undefined)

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

const scoped = (ctx: Ctx, type: string, ids: string[]) =>
  [discord(ctx).command?.name ?? "event", type, ...ids].join("_")

const family = (type: string, label: string, ids: number) => {
  const keys = Array.from({ length: ids }, () => arg.string())
  return [
    defineFunction({
      name: `$${type}Cooldown`,
      args: [...keys, arg.string(), arg.lazy().optional()],
      run: (ctx, ...a) => {
        const code = a.pop() as Lazy | undefined
        const duration = a.pop() as string
        return apply(ctx, scoped(ctx, type, a as string[]), duration, code)
      },
    }),
    defineFunction({
      name: `$get${label}CooldownTime`,
      args: keys,
      run: (ctx, ...a) => timeLeft(ctx, scoped(ctx, type, a as string[])),
    }),
    defineFunction({
      name: `$delete${label}Cooldown`,
      args: keys,
      run: (ctx, ...a) => remove(ctx, scoped(ctx, type, a as string[])),
    }),
  ]
}

export default defineModule({
  name: "cooldown",
  functions: [
    defineFunction({
      name: "$cooldown",
      args: [arg.string(), arg.string(), arg.lazy().optional()],
      run: (ctx, id, duration, code) => apply(ctx, id, duration, code),
    }),
    defineFunction({ name: "$getCooldownTime", args: [arg.string()], run: (ctx, id) => timeLeft(ctx, id) }),
    defineFunction({ name: "$deleteCooldown", args: [arg.string()], run: (ctx, id) => remove(ctx, id) }),
    ...family("user", "User", 1),
    ...family("guild", "Guild", 1),
    ...family("channel", "Channel", 1),
    ...family("member", "Member", 2),
  ],
})
