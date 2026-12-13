import { arg, type Ctx, defineFunction, defineModule, type FunctionDef } from "@/core"
import { discord } from "@/discord/data"
import {
  audit,
  automodRule,
  type Bulk,
  bulk,
  channel,
  effect,
  emoji,
  entitlement,
  guild,
  invite,
  member,
  message,
  presence,
  readProp,
  role,
  scheduledEvent,
  sound,
  stage,
  sticker,
  subscription,
  type Table,
  user,
  voiceServer,
  voiceState,
} from "@/discord/shared/state"
import { plain } from "@/discord/views"

const nested = (x: unknown) => ((x as { user?: unknown } | undefined)?.user ?? x) as unknown

const getter = (name: string, table: Table, pick: (ctx: Ctx) => unknown) =>
  defineFunction({
    name,
    args: [arg.enum(Object.keys(table)), arg.string().optional()],
    run: (ctx, prop, sep) => readProp(ctx, table, prop, pick(ctx), sep),
  })

const pair = (name: string, table: Table, unwrap: (x: unknown) => unknown = (x) => x) => [
  getter(`$new${name}`, table, (ctx) => unwrap(discord(ctx).event)),
  getter(`$old${name}`, table, (ctx) => unwrap(discord(ctx).old)),
]

const functions: FunctionDef[] = [
  getter("$auditLog", audit, (ctx) => discord(ctx).event),
  defineFunction({
    name: "$bulk",
    brackets: false,
    args: [arg.enum(Object.keys(bulk)), arg.string().optional()],
    run: (ctx, prop, sep) => {
      const { event, old } = discord(ctx)
      const messages =
        (old as Bulk | undefined) ?? ((event as { ids?: string[] } | undefined)?.ids ?? []).map((id) => ({ id }))
      return prop === undefined ? plain(messages) : readProp(ctx, bulk, prop, messages, sep)
    },
  }),
  defineFunction({
    name: "$effect",
    args: [arg.enum(Object.keys(effect))],
    run: (ctx, prop) => readProp(ctx, effect, prop, discord(ctx).event),
  }),
  ...pair("AutomodRule", automodRule),
  ...pair("Channel", channel),
  ...pair("Emoji", emoji),
  ...pair("Entitlement", entitlement),
  ...pair("Guild", guild),
  ...pair("Invite", invite),
  ...pair("Member", member),
  ...pair("Message", message),
  ...pair("Presence", presence),
  getter("$newRole", role, (ctx) => {
    const { event, old } = discord(ctx)
    const e = event as { role?: unknown; role_id?: string } | undefined
    return e?.role ?? (e?.role_id ? old : e)
  }),
  getter("$oldRole", role, (ctx) => discord(ctx).old),
  ...pair("ScheduledEvent", scheduledEvent),
  ...pair("Sound", sound),
  ...pair("Stage", stage),
  ...pair("State", voiceState),
  ...pair("Sticker", sticker),
  ...pair("Subscription", subscription),
  ...pair("User", user, nested),
  defineFunction({
    name: "$voiceServer",
    args: [arg.enum(Object.keys(voiceServer))],
    run: (ctx, prop) => readProp(ctx, voiceServer, prop, discord(ctx).event),
  }),
]

export default defineModule({ name: "state", functions })
