import type { APIChannel, APIGuildMember } from "discord-api-types/v10"
import {
  type Arg,
  arg,
  type Ctx,
  DefeatError,
  defineFunction,
  defineModule,
  type Lazy,
  type MaybePromise,
  type Result,
  Signal,
  stringify,
  then,
} from "@/core"
import { matchEnum } from "@/core/check"
import { contextChannel, contextUser, discord } from "@/discord/data"

const fail = (code: Lazy | undefined): MaybePromise<Result> =>
  code ? then(code(), (r) => (r instanceof Signal ? r : new Signal("return", stringify(r)))) : new Signal("stop")

const source = (ctx: Ctx) => {
  const { message, event } = discord(ctx)
  return (message ?? event) as { guild_id?: string; member?: Partial<APIGuildMember> } | undefined
}

const only = (name: string, allowed: (ctx: Ctx, ids: string[], guild: string) => MaybePromise<boolean>) =>
  defineFunction({
    name,
    args: [arg.lazy(), arg.string().rest()],
    run: async (ctx, code, ids) => {
      const guild = source(ctx)?.guild_id
      return guild && (await allowed(ctx, ids, guild)) ? undefined : fail(code)
    },
  })

export default defineModule({
  name: "limiter",
  functions: [
    defineFunction({
      name: "$onlyForUsers",
      args: [arg.lazy(), arg.string().rest()],
      run: (ctx, code, ids) => {
        let user: string | undefined
        try {
          user = contextUser(ctx, "$onlyForUsers")
        } catch {}
        return user && ids.includes(user) ? undefined : fail(code)
      },
    }),
    only("$onlyForGuilds", (_ctx, ids, guild) => ids.includes(guild)),
    defineFunction({
      name: "$onlyForChannels",
      args: [arg.lazy(), arg.string().rest()],
      run: (ctx, code, ids) => (ids.includes(contextChannel(ctx, "$onlyForChannels")) ? undefined : fail(code)),
    }),
    only("$onlyForCategories", async (ctx, ids) => {
      const channel: APIChannel = await discord(ctx).client.fetchChannel(contextChannel(ctx, "$onlyForCategories"))
      const parent = "parent_id" in channel ? channel.parent_id : undefined
      return !!parent && ids.includes(parent)
    }),
    only("$onlyForRoles", async (ctx, ids, guild) => {
      const roles =
        source(ctx)?.member?.roles ??
        (await discord(ctx).client.fetchMember(guild, contextUser(ctx, "$onlyForRoles"))).roles
      return ids.some((id) => roles.includes(id))
    }),
    defineFunction({
      name: "$onlyIf",
      args: [arg.expr(), arg.lazy().optional()],
      run: (_ctx, ok, code) => (ok ? undefined : fail(code)),
    }),
    defineFunction({
      name: "$callFunction",
      args: [arg.string(), arg.string().rest().optional()],
      run: (ctx, name, values) => {
        const { client } = discord(ctx)
        const fn = client.registry.get(name.startsWith("$") ? name : `$${name}`)
        if (!fn) throw new DefeatError(`$callFunction: unknown function "${name}"`)
        if (fn.tier === "unsafe" && !client.compileOptions.allowUnsafe)
          throw new DefeatError(`$callFunction: ${fn.name} is unsafe and disabled (enable allowUnsafe to use it)`)
        if (fn.tier === "admin" && client.options.sandbox)
          throw new DefeatError(`$callFunction: ${fn.name} acts on the whole bot and is disabled in sandbox mode`)
        const convert = (spec: Arg, v: string | undefined) => {
          if (v === undefined || (v === "" && spec.isOptional)) return undefined
          if (spec.kind === "number") {
            const n = Number(v)
            if (v.trim() === "" || Number.isNaN(n))
              throw new DefeatError(`$callFunction: ${fn.name} expects a number, got "${v}"`)
            return n
          }
          if (spec.kind === "bool") return v === "true"
          if (spec.kind === "array") {
            try {
              const parsed: unknown = JSON.parse(v)
              if (Array.isArray(parsed)) return parsed
            } catch {}
            throw new DefeatError(`$callFunction: ${fn.name} expects an array, got "${v}"`)
          }
          if (spec.kind !== "enum") return v
          const found = matchEnum(spec.values ?? [], v)
          if (found === undefined)
            throw new DefeatError(`$callFunction: ${fn.name} expects one of ${spec.values?.join(", ")}, got "${v}"`)
          return found
        }
        const args = (fn.args ?? []).map((spec, i) => {
          if (spec.isRest) return values.slice(i).map((v) => convert(spec, v))
          const v = convert(spec, values[i])
          if (spec.kind === "lazy") return () => v ?? ""
          const truth = (v ?? "") !== "" && v !== "false"
          if (spec.kind === "lazyExpr") return () => truth
          return spec.kind === "expr" ? truth : v
        })
        return fn.run(ctx, ...args)
      },
    }),
  ],
})
