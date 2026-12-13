import type { APIInvite } from "discord-api-types/v10"
import type { Ctx } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { discord } from "@/discord/data"
import { request } from "@/discord/shared/guild"

export type Inviter = { code: string; inviter?: string }
export const uses = new WeakMap<DefeatClient, Map<string, Map<string, number>>>()
export const inviters = new WeakMap<DefeatClient, Map<string, Inviter>>()

export const trackInvites = async (ctx: Ctx, guild: string, user?: string) => {
  const { client } = discord(ctx)
  const invites = await request<(APIInvite & { uses: number })[]>(ctx, "GET", `/guilds/${guild}/invites`)
  const all = uses.get(client) ?? new Map<string, Map<string, number>>()
  uses.set(client, all)
  const before = all.get(guild)
  all.set(guild, new Map(invites.map((i) => [i.code, i.uses])))
  if (!before || !user) return
  const used = invites.find((i) => i.uses > (before.get(i.code) ?? 0))
  if (!used) return
  const known = inviters.get(client) ?? new Map<string, Inviter>()
  inviters.set(client, known)
  known.set(`${guild}:${user}`, { code: used.code, inviter: used.inviter?.id })
}
