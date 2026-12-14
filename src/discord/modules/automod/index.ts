import type { APIAutoModerationRule, GatewayAutoModerationActionExecutionDispatchData } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import {
  AutomodActionProps,
  AutomodRuleProps,
  indexOf,
  nameAt,
  ok,
  pick,
  pickAll,
  request,
  triggerName,
  triggerValue,
  values,
} from "@/discord/shared/guild"

type Draft = {
  trigger_metadata?: Record<string, unknown>
  actions?: unknown[]
  exempt_roles?: string[]
  exempt_channels?: string[]
}

const draft = (ctx: Ctx): Draft => {
  ctx.data.automodRule ??= {}
  return ctx.data.automodRule as Draft
}
const take = (ctx: Ctx) => {
  const d = draft(ctx)
  delete ctx.data.automodRule
  return d
}
const meta = (name: string, key: string, kind: "string" | "bool" | "number" | "presets") =>
  defineFunction({
    name,
    args: [
      kind === "bool"
        ? arg.bool()
        : kind === "number"
          ? arg.number()
          : kind === "presets"
            ? arg.enum(values("AutoModerationRuleKeywordPresetType")).rest()
            : arg.string().rest(),
    ],
    run: (ctx, v) => {
      const d = draft(ctx)
      d.trigger_metadata = {
        ...d.trigger_metadata,
        [key]:
          kind === "presets" ? (v as string[]).map((p) => indexOf("AutoModerationRuleKeywordPresetType", p, 1)) : v,
      }
    },
  })
const execution = (name: string, get: (e: GatewayAutoModerationActionExecutionDispatchData) => unknown) =>
  defineFunction({
    name,
    run: (ctx) => {
      const e = discord(ctx).event as GatewayAutoModerationActionExecutionDispatchData | undefined
      return e?.action ? ((get(e) as string | number | undefined) ?? null) : null
    },
  })
const rule = (ctx: Ctx, guild: string, id: string) =>
  request<APIAutoModerationRule>(
    ctx,
    "GET",
    `/guilds/${contextGuild(ctx, "$getAutomodRule", guild)}/auto-moderation/rules/${id}`,
  )

export default defineModule({
  name: "automod",
  functions: [
    execution("$automodActionType", (e) => nameAt("AutoModerationActionType", e.action.type, 1)),
    execution("$automodAlertSystemMessageID", (e) => e.alert_system_message_id),
    execution("$automodChannelID", (e) => e.action.metadata?.channel_id),
    execution("$automodContent", (e) => e.content),
    execution("$automodCustomMessage", (e) => e.action.metadata?.custom_message),
    execution("$automodDuration", (e) =>
      e.action.metadata?.duration_seconds ? e.action.metadata.duration_seconds * 1000 : null,
    ),
    execution("$automodMatchedContent", (e) => e.matched_content),
    execution("$automodMatchedKeyword", (e) => e.matched_keyword),
    execution("$automodRuleID", (e) => e.rule_id),
    execution("$automodRuleTriggerType", (e) => triggerName(e.rule_trigger_type)),
    defineFunction({
      name: "$createAutomodRule",
      args: [
        arg.string(),
        arg.string(),
        arg.enum(values("AutoModerationRuleTriggerType")),
        arg.enum(values("AutoModerationRuleEventType")),
        arg.bool().optional(),
        arg.string().optional(),
      ],
      run: async (ctx, guild, name, trigger, event, enabled, reason) => {
        const d = take(ctx)
        const body = {
          ...d,
          actions: d.actions ?? [],
          name,
          trigger_type: triggerValue(trigger),
          event_type: indexOf("AutoModerationRuleEventType", event, 1),
          enabled: enabled ?? true,
        }
        const res = await request<APIAutoModerationRule>(
          ctx,
          "POST",
          `/guilds/${contextGuild(ctx, "$createAutomodRule", guild)}/auto-moderation/rules`,
          body,
          reason,
        ).catch(failed(null))
        return res?.id ?? null
      },
    }),
    defineFunction({
      name: "$editAutomodRule",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.enum(values("AutoModerationRuleEventType")).optional(),
        arg.bool().optional(),
        arg.string().optional(),
      ],
      run: (ctx, guild, id, name, event, enabled, reason) => {
        const body = {
          ...take(ctx),
          name: name || undefined,
          event_type: event ? indexOf("AutoModerationRuleEventType", event, 1) : undefined,
          enabled,
        }
        return ok(
          request(
            ctx,
            "PATCH",
            `/guilds/${contextGuild(ctx, "$editAutomodRule", guild)}/auto-moderation/rules/${id}`,
            body,
            reason,
          ),
        )
      },
    }),
    defineFunction({
      name: "$deleteAutomodRule",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, guild, id, reason) =>
        ok(
          request(
            ctx,
            "DELETE",
            `/guilds/${contextGuild(ctx, "$deleteAutomodRule", guild)}/auto-moderation/rules/${id}`,
            undefined,
            reason,
          ),
        ),
    }),
    defineFunction({
      name: "$getAutomodRule",
      args: [arg.string(), arg.string(), arg.enum(values("AutomodRuleProperty")).optional(), arg.string().optional()],
      run: async (ctx, guild, id, prop, sep) => pick(AutomodRuleProps, await rule(ctx, guild, id), prop, sep),
    }),
    defineFunction({
      name: "$getAutomodRuleActions",
      args: [
        arg.string(),
        arg.string(),
        arg.enum(values("AutomodRuleActionProperty")).optional(),
        arg.string().optional(),
      ],
      run: async (ctx, guild, id, prop, sep) =>
        pickAll(AutomodActionProps, (await rule(ctx, guild, id)).actions, prop, sep),
    }),
    defineFunction({
      name: "$setAutomodAction",
      args: [
        arg.enum(values("AutoModerationActionType")),
        arg.string().optional(),
        arg.number().optional(),
        arg.string().optional(),
      ],
      run: (ctx, type, channel, duration, message) => {
        const d = draft(ctx)
        d.actions = [
          ...(d.actions ?? []),
          {
            type: indexOf("AutoModerationActionType", type, 1),
            metadata: { channel_id: channel, duration_seconds: duration, custom_message: message },
          },
        ]
      },
    }),
    defineFunction({
      name: "$setAutomodExemptChannels",
      args: [arg.string().rest()],
      run: (ctx, channels) => {
        draft(ctx).exempt_channels = channels
      },
    }),
    defineFunction({
      name: "$setAutomodExemptRoles",
      args: [arg.string().rest()],
      run: (ctx, roles) => {
        draft(ctx).exempt_roles = roles
      },
    }),
    meta("$setAutomodAllowList", "allow_list", "string"),
    meta("$setAutomodKeywordFilter", "keyword_filter", "string"),
    meta("$setAutomodRegexFilter", "regex_patterns", "string"),
    meta("$setAutomodPresets", "presets", "presets"),
    meta("$setAutomodMentionRaidProtection", "mention_raid_protection_enabled", "bool"),
    meta("$setAutomodMentionTotalLimit", "mention_total_limit", "number"),
  ],
})
