import type { AllowedMentionsTypes } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule, then } from "@/core"
import { contextChannel, contextUser, discord } from "@/discord/data"
import { findMessage, type Message } from "@/discord/shared/message"

type Kind = "users" | "roles" | "everyone"
const ALL: Kind[] = ["users", "roles", "everyone"]

const mentions = (ctx: Ctx) => discord(ctx).container.allowedMentions
const setParse = (ctx: Ctx, parse: Kind[]) => {
  mentions(ctx).parse = parse as AllowedMentionsTypes[]
}
const parsed = (ctx: Ctx) => mentions(ctx).parse as Kind[]
const without = (ctx: Ctx, kind: Kind) =>
  setParse(
    ctx,
    parsed(ctx).filter((k) => k !== kind),
  )
const withKind = (ctx: Ctx, kind: "users" | "roles") => {
  delete mentions(ctx)[kind]
  setParse(ctx, [...new Set([...parsed(ctx), kind])])
}

const channelIds = (m: Message) => [...new Set([...m.content.matchAll(/<#(\d+)>/g)].map((x) => x[1] as string))]

const current = (ctx: Ctx, fn: string) => findMessage(ctx, fn)

const pick = (name: string, ids: (m: Message) => string[], fallback?: (ctx: Ctx) => string) =>
  defineFunction({
    name,
    brackets: false,
    args: fallback ? [arg.number(), arg.bool().optional()] : [arg.number()],
    run: (ctx, i, returnFallback) =>
      then(current(ctx, name), (m) => {
        const all = ids(m)
        if (i === undefined) return all
        return all.at(i) ?? (returnFallback && fallback ? fallback(ctx) : undefined)
      }),
  })

const counter = (name: string, ids: (m: Message) => string[]) =>
  defineFunction({ name, run: (ctx) => then(current(ctx, name), (m) => ids(m).length) })

const has = (name: string, ids: (m: Message) => string[]) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string()],
    run: (ctx, c, m, id) => then(findMessage(ctx, name, c, m), (msg) => ids(msg).includes(id.replace(/\D/g, ""))),
  })

const users = (m: Message) => (m.mentions ?? []).map((u) => u.id)
const roles = (m: Message) => m.mention_roles ?? []

export default defineModule({
  name: "mention",
  functions: [
    pick("$mentioned", users, (ctx) => contextUser(ctx, "$mentioned")),
    pick("$mentionedChannels", channelIds, (ctx) => contextChannel(ctx, "$mentionedChannels")),
    pick("$mentionedRoles", roles),
    counter("$mentionedUserCount", users),
    counter("$mentionedRoleCount", roles),
    counter("$mentionedChannelCount", channelIds),
    has("$isUserMentioned", users),
    has("$isRoleMentioned", roles),
    has("$isChannelMentioned", channelIds),
    defineFunction({ name: "$disableAllMentions", run: (ctx) => setParse(ctx, []) }),
    defineFunction({ name: "$disableEveryoneMention", run: (ctx) => without(ctx, "everyone") }),
    defineFunction({
      name: "$disableRoleMentions",
      run: (ctx) => {
        without(ctx, "roles")
        mentions(ctx).roles = []
      },
    }),
    defineFunction({
      name: "$disableUserMentions",
      run: (ctx) => {
        without(ctx, "users")
        mentions(ctx).users = []
      },
    }),
    defineFunction({
      name: "$enableAllMentions",
      run: (ctx) => {
        const m = mentions(ctx)
        delete m.users
        delete m.roles
        setParse(ctx, ALL)
      },
    }),
    defineFunction({
      name: "$enableRoleMentions",
      brackets: false,
      args: [arg.string().optional(), arg.string().rest()],
      run: (ctx, _guild, ids) => {
        if (!ids.length) return withKind(ctx, "roles")
        without(ctx, "roles")
        mentions(ctx).roles = ids
      },
    }),
    defineFunction({
      name: "$enableUserMentions",
      brackets: false,
      args: [arg.string().rest()],
      run: (ctx, ids) => {
        if (!ids.length) return withKind(ctx, "users")
        without(ctx, "users")
        mentions(ctx).users = ids
      },
    }),
    defineFunction({
      name: "$nomention",
      run: (ctx) => {
        discord(ctx).container.replyPing = false
      },
    }),
  ],
})
