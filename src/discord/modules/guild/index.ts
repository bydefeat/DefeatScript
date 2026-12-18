import {
  type APIBan,
  type APIChannel,
  type APIGuildPreview,
  type APISoundboardSound,
  type APIStageInstance,
  type APITemplate,
  GuildSystemChannelFlags,
} from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, type Value } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { contextGuild, contextUser, discord, eventGuild } from "@/discord/data"
import { failed } from "@/discord/failures"
import { registerGuildCommands } from "@/discord/interactions"
import { CHANNEL_TYPES } from "@/discord/shared/channel"
import {
  AutomodRuleProps,
  cdn,
  type Guild,
  guildOf,
  InviteProps,
  image,
  indexOf,
  nameAt,
  ok,
  type Props,
  pick,
  pickAll,
  request,
  ScheduledEventProps,
  SoundProps,
  time,
  values,
  WebhookProps,
} from "@/discord/shared/guild"
import { paginate } from "@/discord/shared/paginate"
import { flagNames, list, plain, snowflakeTime } from "@/discord/views"

const ID = /^\d{16,20}$/
const LOCALES = [
  "id",
  "en-US",
  "en-GB",
  "bg",
  "zh-CN",
  "zh-TW",
  "hr",
  "cs",
  "da",
  "nl",
  "fi",
  "fr",
  "de",
  "el",
  "hi",
  "hu",
  "it",
  "ja",
  "ko",
  "lt",
  "no",
  "pl",
  "pt-BR",
  "ro",
  "ru",
  "es-ES",
  "es-419",
  "sv-SE",
  "th",
  "tr",
  "uk",
  "vi",
]

const feature = (name: string) => name.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, "_").toUpperCase()
const tier = (g: Guild, limits: number[]) => limits[g.premium_tier] ?? null
const members = (g: Guild) => g.members ?? []
const channels = (ctx: Ctx, g: Guild) => g.channels ?? request<APIChannel[]>(ctx, "GET", `/guilds/${g.id}/channels`)
const sorted = (g: Guild) =>
  g.roles.filter((r) => r.id !== g.id).sort((a, b) => a.position - b.position || (BigInt(b.id) > BigInt(a.id) ? 1 : -1))

const getter = (name: string, get: (g: Guild, ctx: Ctx) => unknown) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional()],
    run: async (ctx, id) => plain((await get(await guildOf(ctx, name, id), ctx)) ?? null),
  })

const leaveGuild = defineFunction({
  name: "$leaveGuild",
  description:
    "Makes the bot leave a guild and returns whether it worked. $guildLeave is the same function under its old name",
  brackets: false,
  args: [arg.string().optional()],
  run: (ctx, id) => ok(request(ctx, "DELETE", `/users/@me/guilds/${contextGuild(ctx, "$leaveGuild", id)}`)),
})

const separated = (name: string, get: (g: Guild, ctx: Ctx) => unknown[] | Promise<unknown[]>) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional(), arg.string().optional()],
    run: async (ctx, id, sep) => list(await get(await guildOf(ctx, name, id), ctx), sep),
  })

const icon = (name: string, path: string, field: "icon" | "banner" | "splash" | "discovery_splash") =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional(), arg.number().optional(), arg.string().optional()],
    run: async (ctx, id, size, ext) => {
      const g = await guildOf(ctx, name, id)
      return cdn(`${path}/${g.id}`, g[field], size, ext)
    },
  })

const fetched = <T>(
  name: string,
  path: (id: string) => string,
  props: Props<T>,
  property: string,
  unwrap?: (r: unknown) => T[],
) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional(), arg.enum(values(property)).optional(), arg.string().optional()],
    run: async (ctx, id, prop, sep) => {
      const res = await request(ctx, "GET", path(contextGuild(ctx, name, id))).catch(failed(null))
      if (res === null) return null
      return pickAll(props, unwrap ? unwrap(res) : (res as T[]), prop, sep)
    },
  })

const StageProps: Props<APIStageInstance> = {
  channelID: (s) => s.channel_id,
  id: (s) => s.id,
  topic: (s) => s.topic,
  timestamp: (s) => snowflakeTime(s.id),
  guildID: (s) => s.guild_id,
  privacyLevel: (s) => nameAt("StageInstancePrivacyLevel", s.privacy_level, 1),
  eventId: (s) => s.guild_scheduled_event_id,
}

const PreviewProps: Props<APIGuildPreview> = {
  id: (p) => p.id,
  name: (p) => p.name,
  description: (p) => p.description,
  features: (p) => p.features,
  timestamp: (p) => snowflakeTime(p.id),
  icon: (p) => cdn(`icons/${p.id}`, p.icon),
  splash: (p) => cdn(`splashes/${p.id}`, p.splash),
  emojis: (p) => p.emojis.map((e) => e.id),
  stickers: (p) => p.stickers.map((s) => s.id),
  discoverySplash: (p) => cdn(`discovery-splashes/${p.id}`, p.discovery_splash),
  approximateMemberCount: (p) => p.approximate_member_count,
  approximatePresenceCount: (p) => p.approximate_presence_count,
}

const TemplateProps: Props<APITemplate> = {
  code: (t) => t.code,
  name: (t) => t.name,
  description: (t) => t.description,
  guildID: (t) => t.source_guild_id,
  authorID: (t) => t.creator_id,
  timestamp: (t) => time(t.created_at),
  updatedTimestamp: (t) => time(t.updated_at),
  url: (t) => `https://discord.new/${t.code}`,
  usageCount: (t) => t.usage_count,
  unSynced: (t) => t.is_dirty,
}

const template = (ctx: Ctx, code: string) => request<APITemplate>(ctx, "GET", `/guilds/templates/${code}`)

const set = (
  name: string,
  field: string,
  value: (ctx: Ctx, v: string | undefined) => unknown = (_ctx, v) => v || null,
) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string().optional(), arg.string().optional()],
    run: async (ctx, id, v, reason) =>
      ok(
        Promise.resolve(value(ctx, v)).then((body) =>
          request(ctx, "PATCH", `/guilds/${contextGuild(ctx, name, id)}`, { [field]: body }, reason),
        ),
      ),
  })

const setEnum = (name: string, field: string, enumName: string, map: (v: string) => unknown) =>
  defineFunction({
    name,
    args: [arg.string(), arg.enum(values(enumName)).optional(), arg.string().optional()],
    run: (ctx, id, v, reason) =>
      ok(request(ctx, "PATCH", `/guilds/${contextGuild(ctx, name, id)}`, { [field]: v ? map(v) : null }, reason)),
  })

const readSettings = (name: string, path: string) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional()],
    run: async (ctx, id) =>
      plain((await request(ctx, "GET", `/guilds/${contextGuild(ctx, name, id)}/${path}`).catch(failed(null))) ?? null),
  })

const editSettings = (name: string, method: string, path: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.any(), arg.string().optional()],
    run: (ctx, id, json, reason) => {
      const body = typeof json === "string" ? (JSON.parse(json) as Value) : json
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new DefeatError(`${name}: JSON is not an object`)
      return ok(request(ctx, method, `/guilds/${contextGuild(ctx, name, id)}/${path}`, body, reason))
    },
  })

const incident = (name: string, field: "dms_disabled_until" | "invites_disabled_until") =>
  defineFunction({
    name,
    args: [arg.string(), arg.string().optional()],
    run: async (ctx, id, duration) => {
      const g = await guildOf(ctx, name, id)
      const ms = duration ? parseDuration(duration) : 0
      return ok(
        request(ctx, "PUT", `/guilds/${g.id}/incident-actions`, {
          invites_disabled_until: g.incidents_data?.invites_disabled_until ?? null,
          dms_disabled_until: g.incidents_data?.dms_disabled_until ?? null,
          [field]: ms ? new Date(Date.now() + ms).toISOString() : null,
        }),
      )
    },
  })

const exists = (name: string, find: (g: Guild, ctx: Ctx, id: string) => unknown) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string()],
    run: async (ctx, guild, id) => ID.test(id) && Boolean(await find(await guildOf(ctx, name, guild), ctx, id)),
  })

const hasFeatures = (name: string, all: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.enum(values("GuildFeature")).rest()],
    run: async (ctx, id, features) => {
      const g = await guildOf(ctx, name, id)
      const has = (f: string) => g.features.includes(feature(f) as never)
      return all ? features.every(has) : features.some(has)
    },
  })

const appCommands = (ctx: Ctx, guild: string, body: unknown[]) => {
  const app = discord(ctx).client.user?.id
  if (!app) throw new DefeatError("The bot is not logged in")
  return ok(request(ctx, "PUT", `/applications/${app}/guilds/${guild}/commands`, body))
}

export default defineModule({
  name: "guild",
  functions: [
    defineFunction({
      name: "$guildID",
      brackets: false,
      args: [arg.string().rest()],
      run: (ctx, name) => {
        if (!name?.length) return eventGuild(ctx) ? contextGuild(ctx, "$guildID") : undefined
        const wanted = name.join(";")
        return [...discord(ctx).client.cache.guilds.values()].find((g) => g.name === wanted)?.id ?? null
      },
    }),
    defineFunction({ name: "$guildCount", run: (ctx) => discord(ctx).client.cache.guilds.size }),
    defineFunction({
      name: "$guildIDs",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, sep) => list([...discord(ctx).client.cache.guilds.keys()], sep),
    }),
    defineFunction({
      name: "$guildNames",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, sep) =>
        list(
          [...discord(ctx).client.cache.guilds.values()].map((g) => g.name),
          sep,
        ),
    }),
    defineFunction({
      name: "$randomGuildID",
      run: (ctx) => {
        const ids = [...discord(ctx).client.cache.guilds.keys()]
        return ids[Math.floor(Math.random() * ids.length)] ?? null
      },
    }),
    defineFunction({
      name: "$guildExists",
      args: [arg.string()],
      run: (ctx, id) => ID.test(id) && discord(ctx).client.cache.guilds.has(id),
    }),
    getter("$guildAfkChannelID", (g) => g.afk_channel_id),
    getter("$guildAfkTimeout", (g) => g.afk_timeout),
    getter("$guildApproximateMemberCount", (g) => g.approximate_member_count ?? 0),
    getter("$guildApproximatePresenceCount", (g) => g.approximate_presence_count ?? 0),
    getter("$guildAvailable", (g) => !g.unavailable),
    getter("$guildBoostCount", (g) => g.premium_subscription_count ?? 0),
    getter("$guildBoostLevel", (g) => g.premium_tier),
    getter("$guildBoostProgressBarEnabled", (g) => g.premium_progress_bar_enabled),
    getter("$guildBoostRoleID", (g) => g.roles.find((r) => r.tags && "premium_subscriber" in r.tags)?.id),
    getter("$guildBotCount", (g) => members(g).filter((m) => m.user.bot).length),
    getter("$guildCreatedAt", (g) => snowflakeTime(g.id)),
    getter("$guildDefaultMessageNotifications", (g) =>
      nameAt("GuildDefaultMessageNotifications", g.default_message_notifications),
    ),
    getter("$guildDescription", (g) => g.description),
    getter("$guildDmSpamDetectedAt", (g) => time(g.incidents_data?.dm_spam_detected_at) ?? 0),
    getter("$guildDmsDisabledUntil", (g) => time(g.incidents_data?.dms_disabled_until) ?? 0),
    getter("$guildInvitesDisabledUntil", (g) => time(g.incidents_data?.invites_disabled_until) ?? 0),
    getter("$guildRaidDetectedAt", (g) => time(g.incidents_data?.raid_detected_at) ?? 0),
    getter("$guildEmojiLimit", (g) => tier(g, [100, 200, 300, 500])),
    getter("$guildStickerLimit", (g) => tier(g, [5, 15, 30, 60])),
    getter("$guildSoundboardLimit", (g) => tier(g, [8, 24, 36, 48])),
    getter("$guildExplicitContentFilter", (g) => nameAt("GuildExplicitContentFilter", g.explicit_content_filter)),
    getter(
      "$guildHasTemplate",
      async (g, ctx) => (await request<unknown[]>(ctx, "GET", `/guilds/${g.id}/templates`)).length > 0,
    ),
    getter(
      "$guildTemplateCode",
      async (g, ctx) => (await request<APITemplate[]>(ctx, "GET", `/guilds/${g.id}/templates`))[0]?.code,
    ),
    getter("$guildHighestRoleID", (g) => sorted(g).at(-1)?.id ?? g.id),
    getter("$guildLowestRoleID", (g) => sorted(g)[0]?.id ?? g.id),
    getter("$guildLarge", (g) => g.large ?? false),
    getter("$guildMFALevel", (g) => nameAt("GuildMFALevel", g.mfa_level)),
    getter("$guildMaxStageVideoChannelUsers", (g) => g.max_stage_video_channel_users),
    getter("$guildMaxVideoChannelUsers", (g) => g.max_video_channel_users),
    getter("$guildMaximumBitrate", (g) =>
      g.features.includes("VIP_REGIONS" as never) ? 384000 : tier(g, [96000, 128000, 256000, 384000]),
    ),
    getter("$guildMaximumMembers", (g) => g.max_members),
    getter("$guildMaximumPresences", (g) => g.max_presences),
    getter("$guildMaximumStageBitrate", () => 64000),
    getter("$guildNSFWLevel", (g) => nameAt("GuildNSFWLevel", g.nsfw_level)),
    getter("$guildName", (g) => g.name),
    getter("$guildNameAcronym", (g) =>
      g.name
        .replace(/'s /g, " ")
        .replace(/\w+/g, (w) => w[0] as string)
        .replace(/\s/g, ""),
    ),
    getter("$guildOwnerID", (g) => g.owner_id),
    getter("$guildPartnered", (g) => g.features.includes("PARTNERED" as never)),
    getter("$guildVerified", (g) => g.features.includes("VERIFIED" as never)),
    getter("$guildPreferredLocale", (g) => g.preferred_locale),
    getter("$guildPublicUpdatesChannelID", (g) => g.public_updates_channel_id),
    getter("$guildRulesChannelID", (g) => g.rules_channel_id),
    getter("$guildSafetyAlertsChannelID", (g) => g.safety_alerts_channel_id),
    getter("$guildSystemChannelID", (g) => g.system_channel_id),
    getter("$guildWidgetChannelID", (g) => g.widget_channel_id),
    getter("$guildWidgetChannelEnabled", (g) => g.widget_enabled ?? false),
    getter("$guildRawData", (g) => g),
    getter("$guildRoleCount", (g) => g.roles.length),
    getter("$guildShardID", (g, ctx) => discord(ctx).client.shardFor(g.id)),
    getter(
      "$guildVanityCode",
      async (g, ctx) =>
        g.vanity_url_code ??
        (await request<{ code: string | null }>(ctx, "GET", `/guilds/${g.id}/vanity-url`).catch(failed(null)))?.code,
    ),
    getter(
      "$guildVanityUses",
      async (g, ctx) =>
        (await request<{ uses: number }>(ctx, "GET", `/guilds/${g.id}/vanity-url`).catch(failed(null)))?.uses,
    ),
    getter("$guildVerificationLevel", (g) => nameAt("GuildVerificationLevel", g.verification_level)),
    icon("$guildIcon", "icons", "icon"),
    icon("$guildBanner", "banners", "banner"),
    icon("$guildSplashURL", "splashes", "splash"),
    icon("$guildDiscoverySplash", "discovery-splashes", "discovery_splash"),
    separated("$guildBoosterIDs", (g) =>
      members(g)
        .filter((m) => m.premium_since)
        .map((m) => m.user.id),
    ),
    separated("$guildMemberIDs", (g) => members(g).map((m) => m.user.id)),
    separated("$guildTimedOutMembers", (g) =>
      members(g)
        .filter((m) => m.communication_disabled_until && Date.parse(m.communication_disabled_until) > Date.now())
        .map((m) => m.user.id),
    ),
    separated("$guildChannelIDs", async (g, ctx) => (await channels(ctx, g)).map((c) => c.id)),
    separated("$guildEmojiIDs", (g) => g.emojis.map((e) => e.id)),
    separated("$guildEmojis", (g) => g.emojis.map((e) => `<${e.animated ? "a" : ""}:${e.name}:${e.id}>`)),
    separated("$guildStickerIDs", (g) => (g.stickers ?? []).map((s) => s.id)),
    separated("$guildFeatures", (g) => g.features),
    separated("$guildSystemChannelFlags", (g) => flagNames(GuildSystemChannelFlags, g.system_channel_flags)),
    separated("$guildBannedMembers", async (g, ctx) =>
      (await paginate<APIBan>(discord(ctx).client.rest, `/guilds/${g.id}/bans`, 1000, (b) => b.user.id)).map(
        (b) => b.user.id,
      ),
    ),
    defineFunction({
      name: "$guildRoleIDs",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional(), arg.bool().optional()],
      run: async (ctx, id, sep, everyone) => {
        const g = await guildOf(ctx, "$guildRoleIDs", id)
        return list(
          g.roles.filter((r) => everyone !== false || r.id !== g.id).map((r) => r.id),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$guildChannelCount",
      brackets: false,
      args: [arg.string().optional(), arg.enum(values("ChannelType")).rest()],
      run: async (ctx, id, types) => {
        const wanted = (types ?? []).map((t) => CHANNEL_TYPES[t])
        const all = await channels(ctx, await guildOf(ctx, "$guildChannelCount", id))
        return wanted.length ? all.filter((c) => wanted.includes(c.type)).length : all.length
      },
    }),
    defineFunction({
      name: "$guildEmojiCount",
      brackets: false,
      args: [arg.string().optional(), arg.enum(values("EmojiType")).optional()],
      run: async (ctx, id, type) => {
        const emojis = (await guildOf(ctx, "$guildEmojiCount", id)).emojis
        return type ? emojis.filter((e) => Boolean(e.animated) === (type === "animated")).length : emojis.length
      },
    }),
    defineFunction({
      name: "$guildMemberCount",
      brackets: false,
      args: [arg.string().optional(), arg.enum(values("PresenceStatus")).optional(), arg.bool().optional()],
      run: async (ctx, id, presence, bots = true) => {
        const g = await guildOf(ctx, "$guildMemberCount", id)
        const status = new Map((g.presences ?? []).map((p) => [p.user.id, p.status]))
        if (presence) {
          return members(g).filter((m) => {
            const s = status.get(m.user.id)
            return (presence === "offline" ? !s || s === "offline" : s === presence) && (bots || !m.user.bot)
          }).length
        }
        return bots ? (g.member_count ?? g.approximate_member_count ?? 0) : members(g).filter((m) => !m.user.bot).length
      },
    }),
    defineFunction({
      name: "$guildBanReason",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, id, user) => {
        const path = `/guilds/${contextGuild(ctx, "$guildBanReason", id)}/bans/${contextUser(ctx, "$guildBanReason", user)}`
        return (await request<APIBan>(ctx, "GET", path).catch(failed(null)))?.reason ?? null
      },
    }),
    exists("$guildChannelExists", async (g, ctx, id) => (await channels(ctx, g)).some((c) => c.id === id)),
    exists("$guildEmojiExists", (g, _ctx, id) => g.emojis.some((e) => e.id === id)),
    exists("$guildStickerExists", (g, _ctx, id) => (g.stickers ?? []).some((s) => s.id === id)),
    defineFunction({
      name: "$guildInviteExists",
      args: [arg.string(), arg.string()],
      run: async (ctx, id, code) => {
        const invites = await request<{ code: string }[]>(
          ctx,
          "GET",
          `/guilds/${contextGuild(ctx, "$guildInviteExists", id)}/invites`,
        )
        return invites.some((i) => i.code === code)
      },
    }),
    defineFunction({
      name: "$getGuildInvite",
      args: [arg.string(), arg.string(), arg.enum(values("InviteProperty")).optional()],
      run: async (ctx, id, code, prop) => {
        const invites = await request<{ code: string }[]>(
          ctx,
          "GET",
          `/guilds/${contextGuild(ctx, "$getGuildInvite", id)}/invites`,
        )
        return pick(
          InviteProps,
          invites.find((i) => i.code === code),
          prop,
        )
      },
    }),
    hasFeatures("$guildHasFeatures", true),
    hasFeatures("$guildHasAnyFeatures", false),
    fetched("$guildInvites", (id) => `/guilds/${id}/invites`, InviteProps, "InviteProperty"),
    fetched("$guildWebhooks", (id) => `/guilds/${id}/webhooks`, WebhookProps, "WebhookProperty"),
    fetched(
      "$guildScheduledEvents",
      (id) => `/guilds/${id}/scheduled-events?with_user_count=true`,
      ScheduledEventProps,
      "ScheduledEventProperty",
    ),
    fetched(
      "$guildAutomodRules",
      (id) => `/guilds/${id}/auto-moderation/rules`,
      AutomodRuleProps,
      "AutomodRuleProperty",
    ),
    fetched(
      "$guildSoundboardSounds",
      (id) => `/guilds/${id}/soundboard-sounds`,
      SoundProps,
      "SoundboardSoundProperty",
      (r) => (r as { items: APISoundboardSound[] }).items,
    ),
    defineFunction({
      name: "$guildStageInstances",
      brackets: false,
      args: [arg.string().optional(), arg.enum(values("StageProperty")).optional(), arg.string().optional()],
      run: async (ctx, id, prop, sep) =>
        pickAll(StageProps, (await guildOf(ctx, "$guildStageInstances", id)).stage_instances ?? [], prop, sep),
    }),
    readSettings("$guildOnboarding", "onboarding"),
    readSettings("$guildWelcomeScreen", "welcome-screen"),
    editSettings("$editGuildOnboarding", "PUT", "onboarding"),
    editSettings("$editGuildWelcomeScreen", "PATCH", "welcome-screen"),
    defineFunction({
      name: "$getGuildPreview",
      brackets: false,
      args: [arg.string().optional(), arg.enum(values("GuildPreviewProperty")).optional(), arg.string().optional()],
      run: async (ctx, id, prop, sep) => {
        const path = `/guilds/${contextGuild(ctx, "$getGuildPreview", id)}/preview`
        return pick(PreviewProps, await request<APIGuildPreview>(ctx, "GET", path).catch(failed(undefined)), prop, sep)
      },
    }),
    defineFunction({
      name: "$createGuild",
      tier: "admin",
      args: [arg.string(), arg.string().optional(), arg.string().optional()],
      run: async (ctx, name, url, code) => {
        const body = { name, icon: (await image(ctx, url)) ?? undefined }
        const path = code ? `/guilds/templates/${code}` : "/guilds"
        return (await request<{ id: string }>(ctx, "POST", path, body).catch(failed(null)))?.id ?? null
      },
    }),
    leaveGuild,
    { ...leaveGuild, name: "$guildLeave" },
    defineFunction({
      name: "$deleteGuild",
      tier: "admin",
      args: [arg.string()],
      run: (ctx, id) => ok(request(ctx, "DELETE", `/guilds/${id}`)),
    }),
    defineFunction({
      name: "$createGuildTemplate",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, id, name, description) => {
        const path = `/guilds/${contextGuild(ctx, "$createGuildTemplate", id)}/templates`
        return (await request<APITemplate>(ctx, "POST", path, { name, description }).catch(failed(null)))?.code ?? null
      },
    }),
    defineFunction({
      name: "$getGuildTemplate",
      args: [arg.string(), arg.enum(values("TemplateProperty")).optional()],
      run: async (ctx, code, prop) => pick(TemplateProps, await template(ctx, code), prop),
    }),
    defineFunction({
      name: "$deleteGuildTemplate",
      args: [arg.string()],
      run: async (ctx, code) =>
        ok(template(ctx, code).then((t) => request(ctx, "DELETE", `/guilds/${t.source_guild_id}/templates/${code}`))),
    }),
    defineFunction({
      name: "$editGuildTemplate",
      args: [arg.string(), arg.string().optional(), arg.string().optional()],
      run: async (ctx, code, name, description) =>
        ok(
          template(ctx, code).then((t) =>
            request(ctx, "PATCH", `/guilds/${t.source_guild_id}/templates/${code}`, {
              name: name || undefined,
              description,
            }),
          ),
        ),
    }),
    defineFunction({
      name: "$syncGuildTemplate",
      args: [arg.string()],
      run: async (ctx, code) =>
        ok(template(ctx, code).then((t) => request(ctx, "PUT", `/guilds/${t.source_guild_id}/templates/${code}`))),
    }),
    defineFunction({
      name: "$deleteGuildApplicationCommands",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, id) => appCommands(ctx, contextGuild(ctx, "$deleteGuildApplicationCommands", id), []),
    }),
    defineFunction({
      name: "$registerGuildApplicationCommands",
      brackets: false,
      args: [arg.string().optional()],
      run: async (ctx, id) => {
        await registerGuildCommands(discord(ctx).client, contextGuild(ctx, "$registerGuildApplicationCommands", id))
      },
    }),
    set("$setGuildAFKChannel", "afk_channel_id"),
    set("$setGuildPublicUpdatesChannel", "public_updates_channel_id"),
    set("$setGuildRulesChannel", "rules_channel_id"),
    set("$setGuildSafetyAlertsChannel", "safety_alerts_channel_id"),
    set("$setGuildSystemChannel", "system_channel_id"),
    set("$setGuildBanner", "banner", image),
    set("$setGuildIcon", "icon", image),
    set("$setGuildSplash", "splash", image),
    set("$setGuildDiscoverySplash", "discovery_splash", image),
    defineFunction({
      name: "$setGuildName",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, id, name, reason) =>
        ok(request(ctx, "PATCH", `/guilds/${contextGuild(ctx, "$setGuildName", id)}`, { name }, reason)),
    }),
    defineFunction({
      name: "$setGuildOwner",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, id, owner, reason) =>
        ok(request(ctx, "PATCH", `/guilds/${contextGuild(ctx, "$setGuildOwner", id)}`, { owner_id: owner }, reason)),
    }),
    defineFunction({
      name: "$setGuildAFKTimeout",
      args: [arg.string(), arg.number(), arg.string().optional()],
      run: (ctx, id, seconds, reason) =>
        ok(
          request(
            ctx,
            "PATCH",
            `/guilds/${contextGuild(ctx, "$setGuildAFKTimeout", id)}`,
            { afk_timeout: seconds },
            reason,
          ),
        ),
    }),
    defineFunction({
      name: "$setGuildBoostProgressBar",
      args: [arg.string(), arg.bool(), arg.string().optional()],
      run: (ctx, id, enabled, reason) =>
        ok(
          request(
            ctx,
            "PATCH",
            `/guilds/${contextGuild(ctx, "$setGuildBoostProgressBar", id)}`,
            { premium_progress_bar_enabled: enabled },
            reason,
          ),
        ),
    }),
    setEnum(
      "$setGuildDefaultMessageNotifications",
      "default_message_notifications",
      "GuildDefaultMessageNotifications",
      (v) => indexOf("GuildDefaultMessageNotifications", v),
    ),
    setEnum("$setGuildExplicitContentFilter", "explicit_content_filter", "GuildExplicitContentFilter", (v) =>
      indexOf("GuildExplicitContentFilter", v),
    ),
    setEnum("$setGuildVerificationLevel", "verification_level", "GuildVerificationLevel", (v) =>
      indexOf("GuildVerificationLevel", v),
    ),
    setEnum("$setGuildPreferredLocale", "preferred_locale", "Locale", (v) => LOCALES[values("Locale").indexOf(v)]),
    defineFunction({
      name: "$setGuildMFALevel",
      args: [arg.string(), arg.enum(values("GuildMFALevel")), arg.string().optional()],
      run: (ctx, id, level, reason) =>
        ok(
          request(
            ctx,
            "POST",
            `/guilds/${contextGuild(ctx, "$setGuildMFALevel", id)}/mfa`,
            { level: indexOf("GuildMFALevel", level) },
            reason,
          ),
        ),
    }),
    defineFunction({
      name: "$setGuildPausedInvites",
      args: [arg.string(), arg.bool()],
      run: async (ctx, id, disabled) => {
        const g = await guildOf(ctx, "$setGuildPausedInvites", id)
        const features = g.features.filter((f) => f !== "INVITES_DISABLED")
        return ok(
          request(ctx, "PATCH", `/guilds/${g.id}`, {
            features: disabled ? [...features, "INVITES_DISABLED"] : features,
          }),
        )
      },
    }),
    defineFunction({
      name: "$setGuildWidgetSettings",
      args: [arg.string(), arg.string().optional(), arg.bool().optional(), arg.string().optional()],
      run: async (ctx, id, channel, enabled, reason) => {
        const g = await guildOf(ctx, "$setGuildWidgetSettings", id)
        const body = { channel_id: channel || null, enabled: enabled ?? g.widget_enabled ?? false }
        return ok(request(ctx, "PATCH", `/guilds/${g.id}/widget`, body, reason))
      },
    }),
    incident("$setGuildDmsDisabled", "dms_disabled_until"),
    incident("$setGuildInvitesDisabled", "invites_disabled_until"),
  ],
})
