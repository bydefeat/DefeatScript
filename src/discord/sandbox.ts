import { AsyncLocalStorage } from "node:async_hooks"
import type { APIChannel } from "discord-api-types/v10"
import { DefeatError, type MaybePromise, type Value } from "@/core"
import type { DefeatClient } from "@/discord/client"
import type { Store } from "@/store"

/**
 * The guild a sandboxed script runs for. With ClientOptions.sandbox every run, and everything it
 * starts ($async, timers, socket events), carries one: Discord requests, gateway commands, guild
 * arguments and stored variables are then confined to that guild, as if each guild had its own bot.
 */
export interface Tenant {
  /** undefined in DMs and events that belong to no guild: only DM channels are reachable then */
  guild: string | undefined
  /** In a DM: its channel, so each DM keeps its own variables, timers and schedules */
  dm?: string
}

/** The name a tenant's data is kept under: its guild, or its DM channel. */
export const tenantKey = (tenant: Tenant): string => tenant.guild ?? (tenant.dm ? `dm-${tenant.dm}` : "dm")

/** The tenant a key from tenantKey names. */
export const tenantFromKey = (key: string): Tenant =>
  key.startsWith("dm-") ? { guild: undefined, dm: key.slice(3) } : { guild: key && key !== "dm" ? key : undefined }

const tenants = new AsyncLocalStorage<Tenant>()

/** The tenant of the code running now, undefined outside sandboxed runs. */
export const currentTenant = (): Tenant | undefined => tenants.getStore()

export const withTenant = <T>(tenant: Tenant, fn: () => T): T => tenants.run(tenant, fn)

/** Runs fn as the framework itself, outside any tenant (the sandbox's own lookups). */
export const asFramework = <T>(fn: () => T): T => tenants.exit(fn)

const refuse = (what: string, tenant: Tenant): never => {
  throw new DefeatError(
    `${what} is outside this script's sandbox (${tenant.guild ? `guild ${tenant.guild}` : "a DM"} only)`,
  )
}

/** Throws unless the tenant may use this guild ID in an argument. */
export const checkGuild = (tenant: Tenant, guild: string): void => {
  if (guild !== tenant.guild) refuse(`Guild ${guild}`, tenant)
}

/** Channels a lookup failed for, until when: asking again for each request would only fail again */
const unknownChannels = new WeakMap<DefeatClient, Map<string, number>>()
const UNKNOWN_FOR = 60_000

const channelGuild = async (client: DefeatClient, tenant: Tenant, id: string): Promise<string | null> => {
  const cached = client.cache.raw.channels.get(id)
  if (cached) return cached.guild_id ?? null
  const unknown = unknownChannels.get(client) ?? new Map<string, number>()
  unknownChannels.set(client, unknown)
  const until = unknown.get(id)
  if (until !== undefined) {
    if (until > Date.now()) throw new DefeatError(`Channel ${id} could not be looked up`)
    unknown.delete(id)
  }
  let channel: APIChannel & { guild_id?: string }
  try {
    channel = (await asFramework(() => client.rest.request<APIChannel>("GET", `/channels/${id}`))) as typeof channel
  } catch (e) {
    const status = (e as { status?: number }).status
    // missing or out of reach: not worth asking again for a while (a network error is)
    if (status === 403 || status === 404) {
      if (unknown.size >= 10_000) unknown.delete(unknown.keys().next().value as string)
      unknown.set(id, Date.now() + UNKNOWN_FOR)
    }
    // a refusal Discord counts against the bot's IP is the asking guild's doing
    if (status === 401 || status === 403 || status === 429) client.quotas.invalid(tenant)
    throw e
  }
  client.cache.rememberChannel(channel)
  return channel.guild_id ?? null
}

const owned = async (tenant: Tenant, path: string, guildOf: () => Promise<string | null | undefined>) => {
  const guild = await guildOf().catch(() => undefined)
  // undefined: could not be looked up
  if (guild === undefined || guild !== tenant.guild) refuse(path, tenant)
}

/**
 * Every guild's scripts may write to a user in DMs ($sendDM), so a DM channel takes only what that
 * needs: a message, typing, and a look at the channel. Its history, and the bot's earlier messages
 * there, stay out of reach of other guilds.
 */
const dmAllowed = (method: string, rest: string) =>
  (method === "POST" && (rest === "/messages" || rest === "/typing")) || (method === "GET" && rest === "")

const READ_ONLY = [
  /^\/users\/(@me|\d+)$/,
  /^\/stickers\/\d+$/,
  /^\/sticker-packs(\/\d+)?$/,
  /^\/invites\/[\w-]+$/,
  /^\/guilds\/templates\/[\w-]+$/,
  /^\/voice\/regions$/,
  /^\/gateway(\/bot)?$/,
  /^\/soundboard-default-sounds$/,
  /^\/applications\/(@me|\d+)$/,
  /^\/oauth2\/applications\/@me$/,
]

type Check = (client: DefeatClient, tenant: Tenant, m: RegExpExecArray, method: string) => void | Promise<void>
type Rule = [RegExp, Check]

const allow = () => {}
const ownGuild: Check = (_client, tenant, m) => checkGuild(tenant, m[1] as string)

const RULES: Rule[] = [
  // the token in the route is the permission
  [/^\/interactions\/\d+\/[^/]+\/callback$/, allow],
  [/^\/webhooks\/\d+\/[^/]+(\/.*)?$/, allow],
  [/^\/guilds\/(\d+)(\/.*)?$/, ownGuild],
  [/^\/users\/@me\/guilds\/(\d+)(\/member)?$/, ownGuild],
  [/^\/applications\/[^/]+\/guilds\/(\d+)(\/.*)?$/, ownGuild],
  [
    /^\/(channels|stage-instances)\/(\d+)(\/.*)?$/,
    async (client, tenant, m, method) => {
      const [route, kind, id, rest = ""] = m as unknown as [string, string, string, string?]
      const guild = await channelGuild(client, tenant, id).catch(() => undefined)
      if (guild === null && kind === "channels" && dmAllowed(method, rest)) return
      if (guild === undefined || guild === null || guild !== tenant.guild) refuse(`${method} ${route}`, tenant)
    },
  ],
  [
    // deleting an invite: it must be one of the tenant's guild (reading one is allowed above)
    /^\/invites\/([\w-]+)$/,
    (client, tenant, m) =>
      owned(tenant, m[0], async () => {
        const invite = await asFramework(() => client.rest.request<{ guild?: { id?: string } }>("GET", m[0]))
        return invite.guild?.id ?? undefined
      }),
  ],
  [
    /^\/webhooks\/(\d+)$/,
    (client, tenant, m) =>
      owned(tenant, m[0], async () => {
        const hook = await asFramework(() => client.rest.request<{ guild_id?: string }>("GET", `/webhooks/${m[1]}`))
        return hook.guild_id ?? undefined
      }),
  ],
]

/**
 * Channels and guilds a request body points at, besides its route: a voice move or stage's
 * channel_id, a follow's webhook_channel_id, the message a reply or forward quotes.
 */
const bodyTargets = (body: unknown): { channels: string[]; guilds: string[] } => {
  const b = (body && typeof body === "object" ? body : {}) as {
    channel_id?: unknown
    webhook_channel_id?: unknown
    message_reference?: { channel_id?: unknown; guild_id?: unknown }
  }
  // Discord takes a snowflake as a JSON number too: a number must be checked like the same digits
  const str = (...xs: unknown[]) =>
    xs
      .map((x) => (typeof x === "number" || typeof x === "bigint" ? String(x) : x))
      .filter((x): x is string => typeof x === "string" && x !== "")
  return {
    channels: str(b.channel_id, b.webhook_channel_id, b.message_reference?.channel_id),
    guilds: str(b.message_reference?.guild_id),
  }
}

/**
 * Throws unless a sandboxed script may send this Discord request. Requests are allowed by route:
 * the tenant's own guild, its channels and threads, DM channels (to send only), interaction and
 * webhook token routes (the token is the permission), and a few reads that belong to no guild.
 * Channels the body names must be the tenant's too. Anything else, such as the bot's own
 * profile, global commands or other guilds, is refused.
 */
export async function checkRequest(
  client: DefeatClient,
  tenant: Tenant,
  method: string,
  path: string,
  body?: unknown,
): Promise<void> {
  const route = path.split("?")[0] as string
  const tokenRoute = RULES.slice(0, 2).some(([r]) => r.test(route))
  if (method === "GET" && READ_ONLY.some((r) => r.test(route))) {
    // a read with no guild of its own
  } else if (method === "POST" && (route === "/users/@me/channels" || route === "/stage-instances")) {
    // opening a DM; a stage's channel is checked with the body below
  } else {
    const rule = RULES.map(([r, check]) => [r.exec(route), check] as const).find(([m]) => m)
    if (!rule) refuse(`${method} ${route}`, tenant)
    else await rule[1](client, tenant, rule[0] as RegExpExecArray, method)
  }
  if (tokenRoute) return
  const { channels, guilds } = bodyTargets(body)
  const routeChannel = /^\/channels\/(\d+)/.exec(route)?.[1]
  for (const g of guilds) checkGuild(tenant, g)
  for (const id of channels) {
    if (id === routeChannel) continue
    const guild = await channelGuild(client, tenant, id).catch(() => undefined)
    if (guild === undefined || guild === null || guild !== tenant.guild) refuse(`Channel ${id}`, tenant)
  }
}

/** Throws unless a sandboxed script may send this gateway command. */
export const checkGateway = (tenant: Tenant, op: number, d: unknown): void => {
  const data = d as { guild_id?: string | string[] } | undefined
  if (op === 4 || op === 8 || op === 37) {
    const guilds = Array.isArray(data?.guild_id) ? data.guild_id : [data?.guild_id]
    for (const g of guilds) if (g !== undefined) checkGuild(tenant, g)
    return
  }
  refuse(`Gateway command ${op}`, tenant)
}

/** The store as one tenant sees it: its own keys only, under a prefix the tenant cannot leave. */
export const tenantStore = (store: Store, tenant: Tenant): Store => {
  const prefix = `tenant:${tenantKey(tenant)}:`
  return {
    get: (key: string) => store.get(prefix + key),
    set: (key: string, value: Value, ttl?: number) => store.set(prefix + key, value, ttl),
    delete: (key: string) => store.delete(prefix + key),
    list: (p: string): MaybePromise<[string, Value][]> => {
      const strip = (rows: [string, Value][]) => rows.map(([k, v]) => [k.slice(prefix.length), v] as [string, Value])
      const rows = store.list(prefix + p)
      return rows instanceof Promise ? rows.then(strip) : strip(rows)
    },
  }
}
