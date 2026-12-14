import type { APIAuditLog, APIAuditLogEntry } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild } from "@/discord/data"
import { failed } from "@/discord/failures"
import { type Props, pick, request, values } from "@/discord/shared/guild"
import { snowflakeTime } from "@/discord/views"

const ACTIONS = [
  1, 10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62, 72, 73,
  74, 75, 80, 81, 82, 83, 84, 85, 90, 91, 92, 100, 101, 102, 110, 111, 112, 121, 130, 131, 132, 140, 141, 142, 143, 144,
  145, 146, 150, 151, 163, 164, 165, 166, 167, 190, 191, 192, 193,
]
const TARGETS: [number, string][] = [
  [10, "Guild"],
  [20, "Channel"],
  [30, "User"],
  [40, "Role"],
  [50, "Invite"],
  [60, "Webhook"],
  [70, "Emoji"],
  [80, "Message"],
  [83, "Integration"],
  [90, "StageInstance"],
  [100, "Sticker"],
  [110, "GuildScheduledEvent"],
  [120, "Thread"],
  [130, "ApplicationCommand"],
  [140, "SoundboardSound"],
  [143, "AutoModeration"],
  [147, "User"],
]
const actionName = (n: number) => values("AuditLogEvent")[ACTIONS.indexOf(n)] ?? null

const AuditProps: Props<APIAuditLogEntry> = {
  id: (e) => e.id,
  targetID: (e) => e.target_id,
  timestamp: (e) => snowflakeTime(e.id),
  reason: (e) => e.reason,
  executorID: (e) => e.user_id,
  actionType: (e) => {
    const name = actionName(e.action_type) ?? ""
    if (/Delete|Kick|Prune|BanAdd|Disconnect/.test(name)) return "Delete"
    if (/Create|BanRemove|BotAdd|MessagePin|BlockMessage/.test(name)) return "Create"
    return /Update|Move|Unpin/.test(name) ? "Update" : "All"
  },
  targetType: (e) => TARGETS.find(([max]) => e.action_type < max)?.[1] ?? "Unknown",
  action: (e) => actionName(e.action_type),
  changes: (e) => e.changes ?? [],
  extra: (e) => e.options ?? null,
}

const entries = async (ctx: Ctx, fn: string, guild: string, type: string, user?: string) => {
  const query = new URLSearchParams({ action_type: String(ACTIONS[values("AuditLogEvent").indexOf(type)]) })
  if (user) query.set("user_id", user)
  const log = await request<APIAuditLog>(ctx, "GET", `/guilds/${contextGuild(ctx, fn, guild)}/audit-logs?${query}`)
  return log.audit_log_entries
}

const entry = async (ctx: Ctx, fn: string, guild: string, type: string, user: string | undefined, ...rest: Opt) => {
  const [prop, index, sep] = rest
  const list = await entries(ctx, fn, guild, type, user).catch(failed(null))
  return list ? pick(AuditProps, list.at(index ?? 0), prop, sep) : null
}
type Opt = [string, number | undefined, string | undefined]
const tail = [arg.enum(values("AuditProperty")), arg.number().optional(), arg.string().optional()] as const

export default defineModule({
  name: "audit",
  functions: [
    defineFunction({
      name: "$setAuditLogReason",
      args: [arg.string()],
      run: (ctx, reason) => {
        ctx.data.auditReason = reason
      },
    }),
    defineFunction({
      name: "$fetchAuditLog",
      args: [arg.string(), arg.enum(values("AuditLogEvent")), ...tail],
      run: (ctx, guild, type, ...rest) => entry(ctx, "$fetchAuditLog", guild, type, undefined, ...rest),
    }),
    defineFunction({
      name: "$fetchUserAuditLog",
      args: [arg.string(), arg.string().optional(), arg.enum(values("AuditLogEvent")), ...tail],
      run: (ctx, guild, user, type, ...rest) => entry(ctx, "$fetchUserAuditLog", guild, type, user, ...rest),
    }),
    defineFunction({
      name: "$fetchAuditLogCount",
      args: [arg.string(), arg.enum(values("AuditLogEvent")), arg.string().optional()],
      run: async (ctx, guild, type, user) =>
        (await entries(ctx, "$fetchAuditLogCount", guild, type, user).catch(failed(null)))?.length ?? null,
    }),
  ],
})
