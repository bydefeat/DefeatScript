import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild, contextUser, discord } from "@/discord/data"

type Scope = "Global" | "User" | "Guild"

const ownerId = (ctx: Ctx, scope: Scope, id: string | undefined, fn: string) => {
  if (scope === "Global") return "global"
  if (scope === "User") return contextUser(ctx, fn, id)
  if (!id) {
    // a DM has no guild: guild variables there belong to that one DM channel, not to every DM at once
    const { message, event } = discord(ctx)
    const source = (message ?? event) as
      | { guild_id?: string; channel_id?: string; guild?: { id?: string }; channel?: { id?: string } }
      | undefined
    const channel = source?.channel_id ?? source?.channel?.id
    if (source && !source.guild_id && !source.guild?.id && channel) return `dm-${channel}`
  }
  return contextGuild(ctx, fn, id)
}

const key = (scope: Scope, owner: string, name: string) => `var:${scope.toLowerCase()}:${owner}:${name}`

const scoped = (scope: Scope) => {
  const extra = scope === "Global" ? [] : [arg.string().optional()]
  return [
    defineFunction({
      name: `$set${scope}Var`,
      args: [arg.string(), arg.any(), ...extra],
      run: (ctx, name, value, id) =>
        discord(ctx).client.store.set(
          key(scope, ownerId(ctx, scope, id as string | undefined, `$set${scope}Var`), name),
          value,
        ),
    }),
    defineFunction({
      name: `$get${scope}Var`,
      args: [arg.string(), ...extra, arg.any().optional()],
      run: (ctx, name, ...rest) => {
        const [id, fallback] = scope === "Global" ? [undefined, rest[0]] : rest
        const store = discord(ctx).client.store
        const value = store.get(key(scope, ownerId(ctx, scope, id as string | undefined, `$get${scope}Var`), name))
        return value instanceof Promise ? value.then((v) => v ?? fallback ?? null) : (value ?? fallback ?? null)
      },
    }),
    defineFunction({
      name: `$delete${scope}Var`,
      args: [arg.string(), ...extra],
      run: (ctx, name, id) =>
        discord(ctx).client.store.delete(
          key(scope, ownerId(ctx, scope, id as string | undefined, `$delete${scope}Var`), name),
        ),
    }),
  ]
}

export default defineModule({
  name: "variable",
  functions: [...scoped("Global"), ...scoped("User"), ...scoped("Guild")],
})
