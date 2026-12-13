import type { APIInvite } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextGuild, contextUser, discord } from "@/discord/data"
import { fetchInvite, InviteProps, ok, pick, request, values } from "@/discord/modules/guild/util"

type Inviter = { code: string; inviter?: string }
const uses = new WeakMap<DefeatClient, Map<string, Map<string, number>>>()
const inviters = new WeakMap<DefeatClient, Map<string, Inviter>>()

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

const inviter = async (ctx: Ctx, fn: string, guild?: string, user?: string) => {
  const g = contextGuild(ctx, fn, guild)
  const u = contextUser(ctx, fn, user)
  const key = `${g}:${u}`
  const known = () => inviters.get(discord(ctx).client)?.get(key)
  if (!known()) await trackInvites(ctx, g, u).catch(() => undefined)
  return known()
}

export default defineModule({
  name: "invite",
  functions: [
    defineFunction({
      name: "$getInvite",
      args: [arg.string(), arg.enum(values("InviteProperty")).optional()],
      run: async (ctx, code, prop) => pick(InviteProps, await fetchInvite(ctx, code).catch(() => undefined), prop),
    }),
    defineFunction({
      name: "$inviteExists",
      args: [arg.string()],
      run: (ctx, code) => ok(fetchInvite(ctx, code)),
    }),
    defineFunction({
      name: "$deleteInvite",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, code, reason) => ok(request(ctx, "DELETE", `/invites/${encodeURIComponent(code)}`, undefined, reason)),
    }),
    defineFunction({
      name: "$inviterCode",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, guild, user) => (await inviter(ctx, "$inviterCode", guild, user))?.code ?? null,
    }),
    defineFunction({
      name: "$inviterID",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, guild, user) => (await inviter(ctx, "$inviterID", guild, user))?.inviter ?? null,
    }),
  ],
})
