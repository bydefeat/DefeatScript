import {
  arg,
  type Ctx,
  defineFunction,
  defineModule,
  type Lazy,
  type MaybePromise,
  type Result,
  Signal,
  stringify,
  then,
} from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { discord } from "@/discord/data"
import type { Store } from "@/store"

/** Keys of $cooldown (named by the script) and of the scoped families never share a namespace. */
const KEY = (id: string) => `cd:${id}`

/** Runs fn for a key only once earlier runs for that key in the same store have settled. */
const locks = new WeakMap<Store, Map<string, Promise<unknown>>>()
const exclusive = <T>(store: Store, key: string, fn: () => MaybePromise<T>): MaybePromise<T> => {
  const held = locks.get(store) ?? new Map<string, Promise<unknown>>()
  locks.set(store, held)
  const prev = held.get(key)
  const run = prev ? prev.then(fn) : fn()
  // a synchronous store finishes its check and its write before anything else can run
  if (!(run instanceof Promise)) return run
  const tail = run.then(
    () => {},
    () => {},
  )
  held.set(key, tail)
  void tail.then(() => {
    if (held.get(key) === tail) held.delete(key)
  })
  return run
}

const timeLeft = (ctx: Ctx, id: string) =>
  then(discord(ctx).client.store.get(KEY(id)), (v) => Math.max(0, Number(v ?? 0) - Date.now()))

const remove = (ctx: Ctx, id: string) => then(discord(ctx).client.store.delete(KEY(id)), () => undefined)

/**
 * Starts the cooldown, or reports the time left. The check and the write happen under one lock, so two
 * runs at the same moment on an async store cannot both find the cooldown free.
 */
const claim = (ctx: Ctx, id: string, duration: string): MaybePromise<number> => {
  const ms = parseDuration(duration)
  const store = discord(ctx).client.store
  return exclusive(store, KEY(id), () =>
    then(timeLeft(ctx, id), (left) => (left > 0 ? left : then(store.set(KEY(id), Date.now() + ms, ms), () => 0))),
  )
}

const apply = (ctx: Ctx, id: string, duration: string, code: Lazy | undefined): Result | Promise<Result> =>
  then(claim(ctx, id, duration), (left): Result | Promise<Result> => {
    if (left <= 0) return null
    if (!code) return new Signal("stop")
    ctx.scope.set("cooldown", left)
    return then(code(), (r) => (r instanceof Signal ? r : new Signal("return", stringify(r))))
  })

/** A key no other command, type or ID list can produce: every part is JSON-quoted, then joined. */
const scoped = (ctx: Ctx, type: string, ids: string[]) =>
  `@${JSON.stringify([discord(ctx).command?.name ?? "event", type, ...ids])}`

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
