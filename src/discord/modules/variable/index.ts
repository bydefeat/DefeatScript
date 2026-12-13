import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild, contextUser, discord } from "@/discord/data"

type Scope = "Global" | "User" | "Guild"

const ownerId = (ctx: Ctx, scope: Scope, id: string | undefined, fn: string) => {
  if (scope === "Global") return "global"
  if (scope === "User") return contextUser(ctx, fn, id)
  const message = discord(ctx).message as { guild_id?: string } | undefined
  return !id && message && !message.guild_id ? "dm" : contextGuild(ctx, fn, id)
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
