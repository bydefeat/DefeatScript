import type { APIMessage } from "discord-api-types/v10"
import type { Ctx } from "@/core"
import { DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import type { Command } from "@/discord/commands/prefix"
import type { Container } from "@/discord/container"
import { checkGuild, currentTenant, type Tenant } from "@/discord/sandbox"

export interface DiscordData {
  client: DefeatClient
  container: Container
  message?: APIMessage
  event?: unknown
  old?: unknown
  interaction?: unknown
  command?: Command
  args: string[]
  extras?: unknown
  channel?: string
  /** Under sandbox: the guild this run is confined to, when the event does not say (schedules) */
  tenant?: Tenant
}

export const discord = (ctx: Ctx): DiscordData => ctx.data as unknown as DiscordData

export const currentMessage = (ctx: Ctx, fn: string): APIMessage => {
  const message = discord(ctx).message
  if (!message) throw new DefeatError(`${fn} can only be used where there is a message`)
  return message
}

const field = (ctx: Ctx, key: string): string | undefined => {
  const { message, event } = discord(ctx)
  const source = (message ?? event) as Record<string, unknown> | undefined
  const value = source?.[key]
  return typeof value === "string" ? value : undefined
}

/** Events whose data is the guild itself: its ID is the event's id. */
const GUILD_EVENTS = new Set(["guildCreate", "guildUpdate", "guildDelete", "guildAvailable", "guildUnavailable"])
/** Events whose data is the channel itself: a thread has no channel_id, its ID is the event's id. */
const CHANNEL_EVENTS = new Set([
  "channelCreate",
  "channelUpdate",
  "channelDelete",
  "threadCreate",
  "threadUpdate",
  "threadDelete",
])

const eventType = (ctx: Ctx): string | undefined => discord(ctx).command?.type

const eventId = (ctx: Ctx): string | undefined => {
  const id = (discord(ctx).event as { id?: unknown } | undefined)?.id
  return typeof id === "string" ? id : undefined
}

/** The guild the event belongs to, if any: no sandbox check (contextGuild does that). */
export const eventGuild = (ctx: Ctx): string | undefined => {
  const type = eventType(ctx)
  if (type && GUILD_EVENTS.has(type) && eventId(ctx)) return eventId(ctx)
  return field(ctx, "guild_id") || (discord(ctx).event as { guild?: { id?: string } } | undefined)?.guild?.id
}

export const contextGuild = (ctx: Ctx, fn: string, id?: string): string => {
  const guild = id || eventGuild(ctx)
  if (!guild) throw new DefeatError(`${fn} needs a guild, pass a guild ID or use it inside a server`)
  // under sandbox a script reads and changes only the guild it runs for, variables of other guilds included
  const tenant = discord(ctx).client.options.sandbox ? currentTenant() : undefined
  if (tenant) checkGuild(tenant, guild)
  return guild
}

/** Events whose data is the message itself, without the message being there to run on (a deleted one). */
const MESSAGE_EVENTS = new Set(["messageDelete", "messageUpdate"])

/**
 * The ID of the message the event is about: the command's message, a component interaction's message,
 * a reaction's message_id, or the deleted or edited message of a message event.
 */
export const contextMessageId = (ctx: Ctx): string | undefined => {
  const { message, interaction, event } = discord(ctx)
  if (message?.id) return message.id
  const own = (interaction as { message?: { id?: unknown } } | undefined)?.message?.id
  if (typeof own === "string") return own
  const ref = (event as { message_id?: unknown } | undefined)?.message_id
  if (typeof ref === "string") return ref
  const type = eventType(ctx)
  return type && MESSAGE_EVENTS.has(type) ? eventId(ctx) : undefined
}

/** The channel the event happened in (or the given one). $useChannel does not change it. */
export const contextChannel = (ctx: Ctx, fn: string, id?: string): string => {
  const type = eventType(ctx)
  const channel =
    id ||
    field(ctx, "channel_id") ||
    (discord(ctx).event as { channel?: { id?: string } })?.channel?.id ||
    (type && CHANNEL_EVENTS.has(type) ? eventId(ctx) : undefined)
  if (!channel) throw new DefeatError(`${fn} needs a channel, pass a channel ID`)
  return channel
}

/** Where output goes by default: the given channel, else the one $useChannel picked, else the event's. */
export const outputChannel = (ctx: Ctx, fn: string, id?: string): string =>
  id || discord(ctx).container.channel || contextChannel(ctx, fn)

export const contextUser = (ctx: Ctx, fn: string, id?: string): string => {
  const { message, event } = discord(ctx)
  const e = event as { user?: { id?: string }; user_id?: string; member?: { user?: { id?: string } } } | undefined
  const user = id || message?.author.id || e?.user?.id || e?.user_id || e?.member?.user?.id
  if (!user) throw new DefeatError(`${fn} needs a user, pass a user ID`)
  return user
}

export const auditReason = (reason: string | undefined, ctx: Ctx) => {
  const text = reason || (ctx.data as { auditReason?: string } | undefined)?.auditReason
  return text ? { "X-Audit-Log-Reason": encodeURIComponent(text) } : undefined
}
