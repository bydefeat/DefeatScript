import { exec } from "node:child_process"
import { inspect, promisify } from "node:util"
import type { APIEmoji, APIMessage, APIRole, APISticker } from "discord-api-types/v10"
import { Routes } from "discord-api-types/v10"
import {
  arg,
  type Ctx,
  compile,
  DefeatError,
  defineFunction,
  defineModule,
  type Program,
  Signal,
  type Value,
} from "@/core"
import { discord } from "@/discord/data"
import { failed } from "@/discord/failures"

const instances = new WeakMap<Ctx, string>()

const load = (ctx: Ctx, kind: string, event: unknown) => {
  const data = discord(ctx)
  data.message = undefined
  data.event = event
  instances.set(ctx, kind)
}

const parseBody = (text: string | undefined): unknown => {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export default defineModule({
  name: "unsafe",
  functions: [
    defineFunction({
      name: "$api",
      tier: "unsafe",
      args: [arg.string().optional(), arg.string(), arg.string().rest()],
      run: (ctx, name, method, params) => {
        let path = params[0] ?? ""
        let body = params[1]
        if (name) {
          const route = (Routes as unknown as Record<string, ((...a: string[]) => string) | undefined>)[name]
          if (!route) throw new DefeatError(`Unknown route "${name}"`)
          path = route(...params.slice(0, route.length))
          body = params[route.length]
        }
        return discord(ctx)
          .client.rest.request<Value>(method.toUpperCase(), path, parseBody(body))
          .catch(failed(undefined))
      },
    }),
    defineFunction({
      name: "$coroutine",
      tier: "unsafe",
      args: [arg.lazy()],
      run: (ctx, code) => {
        const forked = ctx.fork({ shareSteps: true })
        Promise.resolve()
          .then(() => code(forked))
          .catch((e) => ctx.onError?.(e))
      },
    }),
    defineFunction({
      name: "$djsEval",
      tier: "unsafe",
      args: [arg.string().rest()],
      run: async (ctx, code) => {
        const client = discord(ctx).client
        const result: unknown = await new Function("client", "ctx", "code", "return eval(code)")(
          client,
          ctx,
          code.join(";"),
        )
        return typeof result === "string" ? result : inspect(result, { depth: 1 })
      },
    }),
    defineFunction({
      name: "$eval",
      tier: "unsafe",
      description:
        "Compiles and runs text as DefeatScript. Unsafe functions are refused in it unless the second argument is true and allowUnsafe is on",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, code, unsafe) => {
        const { client } = discord(ctx)
        const options = unsafe ? client.compileOptions : { sandbox: client.options.sandbox }
        let program: Program
        try {
          program = compile(code, client.registry, options)
        } catch (e) {
          if (e instanceof DefeatError) throw e
          throw new DefeatError(e instanceof Error ? e.message : String(e), undefined, undefined, { cause: e })
        }
        return program.code(ctx)
      },
    }),
    defineFunction({
      name: "$exec",
      tier: "unsafe",
      args: [arg.string()],
      run: async (_ctx, command) => (await promisify(exec)(command, { encoding: "utf8" })).stdout,
    }),
    defineFunction({
      name: "$function",
      tier: "unsafe",
      args: [arg.lazy().rest()],
      run: async (_ctx, codes) => {
        for (const code of codes) {
          const r = await code()
          if (r instanceof Signal) return r.type === "return" ? r.value : r
        }
      },
    }),
    defineFunction({
      name: "$gc",
      tier: "unsafe",
      run: () => {
        const gc = (globalThis as { gc?: () => void }).gc
        if (!gc) return false
        gc()
        return true
      },
    }),
    defineFunction({
      name: "$instanceName",
      run: (ctx) => instances.get(ctx) ?? (discord(ctx).message ? "Message" : undefined),
    }),
    defineFunction({
      name: "$loadChannelContext",
      args: [arg.string()],
      run: async (ctx, id) => {
        const channel = await discord(ctx).client.fetchChannel(id)
        load(ctx, "Channel", { ...channel, channel_id: channel.id })
      },
    }),
    defineFunction({
      name: "$loadEmojiContext",
      args: [arg.string()],
      run: (ctx, id) => {
        for (const guild of discord(ctx).client.cache.guilds.values()) {
          const emoji = guild.emojis.find((e: APIEmoji) => e.id === id)
          if (emoji) return load(ctx, "Emoji", { ...emoji, guild_id: guild.id })
        }
        throw new DefeatError(`$loadEmojiContext: emoji ${id} not found`)
      },
    }),
    defineFunction({
      name: "$loadGuildContext",
      args: [arg.string()],
      run: async (ctx, id) => {
        const guild = await discord(ctx).client.fetchGuild(id)
        load(ctx, "Guild", { ...guild, guild_id: guild.id, guild })
      },
    }),
    defineFunction({
      name: "$loadMemberContext",
      args: [arg.string(), arg.string()],
      run: async (ctx, guild, user) => {
        const member = await discord(ctx).client.fetchMember(guild, user)
        load(ctx, "Member", { ...member, guild_id: guild, user_id: user, member })
      },
    }),
    defineFunction({
      name: "$loadMessageContext",
      args: [arg.string(), arg.string()],
      run: async (ctx, channel, id) => {
        const message = await discord(ctx).client.rest.request<APIMessage>("GET", `/channels/${channel}/messages/${id}`)
        load(ctx, "Message", message)
        discord(ctx).message = message
      },
    }),
    defineFunction({
      name: "$loadRoleContext",
      args: [arg.string(), arg.string()],
      run: async (ctx, guild, id) => {
        const { client } = discord(ctx)
        const role =
          client.cache.guilds.get(guild)?.roles.find((r) => r.id === id) ??
          (await client.rest.request<APIRole>("GET", `/guilds/${guild}/roles/${id}`))
        load(ctx, "Role", { ...role, guild_id: guild, role })
      },
    }),
    defineFunction({
      name: "$loadStickerContext",
      args: [arg.string()],
      run: async (ctx, id) => {
        const sticker = await discord(ctx).client.rest.request<APISticker>("GET", `/stickers/${id}`)
        load(ctx, "Sticker", { ...sticker, sticker })
      },
    }),
    defineFunction({
      name: "$loadUserContext",
      args: [arg.string()],
      run: async (ctx, id) => {
        const user = await discord(ctx).client.fetchUser(id)
        load(ctx, "User", { ...user, user, user_id: user.id })
      },
    }),
  ],
})
