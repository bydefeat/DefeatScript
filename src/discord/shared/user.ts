import type { APIChannel, APIUser } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextUser, discord } from "@/discord/data"
import { currentTenant } from "@/discord/sandbox"
import type { Out } from "@/discord/shared/member"

export type User = APIUser & {
  primary_guild?: { identity_guild_id?: string; identity_enabled?: boolean; tag?: string; badge?: string }
}

export const knownUsers = (client: DefeatClient) => {
  const users = new Map<string, APIUser>()
  for (const g of client.cache.guilds.values())
    for (const m of (g as { members?: { user?: APIUser }[] }).members ?? []) if (m.user) users.set(m.user.id, m.user)
  // the user cache is shared by every guild: under sandbox only the guild's own members are known
  if (!currentTenant()) for (const [id, u] of client.cache.users) users.set(id, u)
  return users
}

export const loadUser = async (ctx: Ctx, fn: string, id?: string): Promise<User> => {
  const { client, message } = discord(ctx)
  const uid = contextUser(ctx, fn, id)
  return (uid === message?.author.id ? message.author : await client.fetchUser(uid)) as User
}

export const dmChannel = (ctx: Ctx, user: string) =>
  discord(ctx).client.rest.request<APIChannel>("POST", "/users/@me/channels", { recipient_id: user })

export const getter = (name: string, get: (u: User) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string()],
    run: async (ctx, id) => get(await loadUser(ctx, name, id)),
  })

export const image = (name: string, get: (u: User, size?: number, ext?: string) => Out, defaultSize?: number) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.number().optional(), arg.string().optional()],
    run: async (ctx, id, size, ext) => get(await loadUser(ctx, name, id), size || defaultSize, ext),
  })

export const flags = (u: User) => u.public_flags ?? u.flags
