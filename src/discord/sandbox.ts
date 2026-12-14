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
}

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

const channelGuild = async (client: DefeatClient, id: string): Promise<string | null> => {
  const cached = client.cache.channels.get(id) as (APIChannel & { guild_id?: string }) | undefined
  if (cached) return cached.guild_id ?? null
  const channel = (await asFramework(() => client.rest.request<APIChannel>("GET", `/channels/${id}`))) as APIChannel & {
    guild_id?: string
  }
  client.cache.channels.set(id, channel)
  return channel.guild_id ?? null
}

const owned = async (tenant: Tenant, path: string, guildOf: () => Promise<string | null | undefined>) => {
  const guild = await guildOf().catch(() => undefined)
  // null: a DM channel (no guild), allowed for every tenant like $sendDM; undefined: could not be looked up
  if (guild === null) return
  if (guild === undefined || guild !== tenant.guild) refuse(path, tenant)
}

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

/**
 * Throws unless a sandboxed script may send this Discord request. Requests are allowed by route:
 * the tenant's own guild, its channels and threads, DM channels, interaction and webhook token
 * routes (the token is the permission), and a few reads that belong to no guild. Anything else,
 * such as the bot's own profile, global commands or other guilds, is refused.
 */
type Rule = [RegExp, (client: DefeatClient, tenant: Tenant, id: string, route: string) => void | Promise<void>]

const allow = () => {}
const ownGuild: Rule[1] = (_client, tenant, id) => checkGuild(tenant, id)

const RULES: Rule[] = [
  // the token in the route is the permission
  [/^\/interactions\/\d+\/[^/]+\/callback$/, allow],
  [/^\/webhooks\/\d+\/[^/]+(\/.*)?$/, allow],
  [/^\/guilds\/(\d+)(\/.*)?$/, ownGuild],
  [/^\/users\/@me\/guilds\/(\d+)(\/member)?$/, ownGuild],
  [/^\/applications\/[^/]+\/guilds\/(\d+)(\/.*)?$/, ownGuild],
  [
    /^\/(?:channels|stage-instances)\/(\d+)(\/.*)?$/,
    (client, tenant, id, route) => owned(tenant, route, () => channelGuild(client, id)),
  ],
  [
    /^\/webhooks\/(\d+)$/,
    (client, tenant, id, route) =>
      owned(tenant, route, async () => {
        const hook = await asFramework(() => client.rest.request<{ guild_id?: string }>("GET", `/webhooks/${id}`))
        return hook.guild_id ?? undefined
      }),
  ],
]

/**
 * Throws unless a sandboxed script may send this Discord request. Requests are allowed by route:
 * the tenant's own guild, its channels and threads, DM channels, interaction and webhook token
 * routes (the token is the permission), and a few reads that belong to no guild. Anything else,
 * such as the bot's own profile, global commands or other guilds, is refused.
 */
export async function checkRequest(client: DefeatClient, tenant: Tenant, method: string, path: string): Promise<void> {
  const route = path.split("?")[0] as string
  if (method === "GET" && READ_ONLY.some((r) => r.test(route))) return
  if (method === "POST" && (route === "/users/@me/channels" || route === "/stage-instances")) return
  for (const [pattern, check] of RULES) {
    const m = pattern.exec(route)
    if (m) return check(client, tenant, m[1] ?? "", route)
  }
  refuse(`${method} ${route}`, tenant)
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
  const prefix = `tenant:${tenant.guild ?? "dm"}:`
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
