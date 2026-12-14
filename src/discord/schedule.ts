import { compile, DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { currentTenant, tenantFromKey, tenantKey } from "@/discord/sandbox"

export interface Scheduled {
  code: string
  at: number
  channel?: string
  guild?: string
  user?: string
}

const MAX_DELAY = 2 ** 31 - 1
const timers = new WeakMap<DefeatClient, Map<string, ReturnType<typeof setTimeout>>>()
const key = (id: string) => `schedule:${id}`

/**
 * Schedules live in the client's own store (so they resume after a restart), not a guild's part of
 * it; under sandbox their IDs carry the guild, so one guild cannot see or cancel another's.
 */
const own = (id: string) => {
  const tenant = currentTenant()
  return tenant ? `${tenantKey(tenant)}/${id}` : id
}

const tenantOfId = (id: string) => tenantFromKey(id.slice(0, Math.max(0, id.indexOf("/"))))

const timersOf = (client: DefeatClient) => {
  const map = timers.get(client) ?? new Map<string, ReturnType<typeof setTimeout>>()
  timers.set(client, map)
  return map
}

const arm = (client: DefeatClient, id: string, entry: Scheduled) => {
  const map = timersOf(client)
  clearTimeout(map.get(id))
  const wait = entry.at - Date.now()
  map.set(
    id,
    setTimeout(
      () => {
        if (wait > MAX_DELAY) return arm(client, id, entry)
        map.delete(id)
        Promise.resolve(client.baseStore.delete(key(id)))
          .then(() => fire(client, id, entry))
          .catch((e) => client.report(e))
      },
      Math.max(0, Math.min(wait, MAX_DELAY)),
    ),
  )
}

const fire = (client: DefeatClient, id: string, entry: Scheduled) => {
  const command = { name: id, code: entry.code }
  const program = compile(entry.code, client.registry, client.compileOptions)
  return client.execute(
    { command, type: "messageCreate", names: [], program },
    {
      args: [],
      channel: entry.channel,
      // the name the script gave, without the guild prefix sandbox adds
      extras: client.options.sandbox ? id.slice(id.indexOf("/") + 1) : id,
      event: { channel_id: entry.channel, guild_id: entry.guild, user_id: entry.user },
      // the guild that scheduled it, from its ID: never the stored entry, which the tenant wrote
      ...(client.options.sandbox ? { tenant: tenantOfId(id) } : {}),
    },
  )
}

/** Longest code a schedule may keep: it is stored, outside any guild's store quota */
const MAX_CODE = 100_000

/** How many schedules a sandbox tenant has waiting */
export const schedulesOf = (client: DefeatClient, tenant: string): number => {
  let n = 0
  for (const id of timersOf(client).keys()) if (id.startsWith(`${tenant}/`)) n++
  return n
}

export const schedule = async (client: DefeatClient, name: string, entry: Scheduled) => {
  const id = own(name)
  if (entry.code.length > MAX_CODE) throw new DefeatError(`$schedule: the code is longer than ${MAX_CODE} characters`)
  const tenant = client.options.sandbox ? currentTenant() : undefined
  if (tenant) {
    const limit = client.quotas.limits.schedules
    // replacing one of its own schedules adds none
    if (!timersOf(client).has(id) && schedulesOf(client, tenantKey(tenant)) >= limit)
      throw new DefeatError(`$schedule: this server has ${limit} schedules waiting: the sandbox quota is reached`)
  }
  compile(entry.code, client.registry, client.compileOptions)
  // its place is taken before the store is awaited: schedules made at once all count
  const map = timersOf(client)
  const reserved = !map.has(id)
  if (reserved) map.set(id, undefined as unknown as ReturnType<typeof setTimeout>)
  try {
    await client.baseStore.set(key(id), entry as never)
  } catch (e) {
    if (reserved && map.get(id) === undefined) map.delete(id)
    throw e
  }
  // the client was destroyed meanwhile: startSchedules arms it on the next login
  if (timers.get(client) !== map) return
  // cancelled while it was being stored: the cancel's delete may have gone first
  if (!map.has(id)) {
    await client.baseStore.delete(key(id))
    return
  }
  arm(client, id, entry)
}

export const cancelSchedule = async (client: DefeatClient, name: string) => {
  const id = own(name)
  clearTimeout(timersOf(client).get(id))
  timersOf(client).delete(id)
  return client.baseStore.delete(key(id))
}

export const scheduled = async (client: DefeatClient, name: string) =>
  (await client.baseStore.get(key(own(name)))) as Scheduled | undefined

export const stopSchedules = (client: DefeatClient) => {
  for (const timer of timersOf(client).values()) clearTimeout(timer)
  timers.delete(client)
}

export const startSchedules = async (client: DefeatClient) => {
  const entries = await client.baseStore.list("schedule:")
  // destroyed while the store was read: destroy() forgets readyAt
  if (!client.readyAt) return
  for (const [k, v] of entries) arm(client, k.slice(9), v as unknown as Scheduled)
}
