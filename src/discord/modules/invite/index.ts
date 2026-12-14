import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild, contextUser, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { fetchInvite, InviteProps, ok, pick, request, values } from "@/discord/shared/guild"
import { inviters, trackInvites } from "@/discord/shared/invite"

const inviter = async (ctx: Ctx, fn: string, guild?: string, user?: string) => {
  const g = contextGuild(ctx, fn, guild)
  const u = contextUser(ctx, fn, user)
  const key = `${g}:${u}`
  const known = () => inviters.get(discord(ctx).client)?.get(key)
  if (!known()) await trackInvites(ctx, g, u).catch(failed(undefined))
  return known()
}

export default defineModule({
  name: "invite",
  functions: [
    defineFunction({
      name: "$getInvite",
      args: [arg.string(), arg.enum(values("InviteProperty")).optional()],
      run: async (ctx, code, prop) => pick(InviteProps, await fetchInvite(ctx, code).catch(failed(undefined)), prop),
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
