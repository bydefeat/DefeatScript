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
      extras: client.options.sandbox ? id.slice(id.indexOf("/") + 1) : id,
      event: { channel_id: entry.channel, guild_id: entry.guild, user_id: entry.user },
      ...(client.options.sandbox ? { tenant: tenantOfId(id) } : {}),
    },
  )
}

const MAX_CODE = 100_000
const MAX_NAME = 200

export const schedulesOf = (client: DefeatClient, tenant: string): number => {
  let n = 0
  for (const id of timersOf(client).keys()) if (id.startsWith(`${tenant}/`)) n++
  return n
}

export const schedule = async (client: DefeatClient, name: string, entry: Scheduled) => {
  const id = own(name)
  if (entry.code.length > MAX_CODE) throw new DefeatError(`$schedule: the code is longer than ${MAX_CODE} characters`)
  if (name.length > MAX_NAME) throw new DefeatError(`$schedule: the name is longer than ${MAX_NAME} characters`)
  if (entry.channel !== undefined && !/^\d{1,20}$/.test(entry.channel))
    throw new DefeatError(`$schedule: "${entry.channel.slice(0, 50)}" is not a channel ID`)
  const tenant = client.options.sandbox ? currentTenant() : undefined
  if (tenant) {
    const limit = client.quotas.limits.schedules
    if (!timersOf(client).has(id) && schedulesOf(client, tenantKey(tenant)) >= limit)
      throw new DefeatError(`$schedule: this server has ${limit} schedules waiting: the sandbox quota is reached`)
  }
  compile(entry.code, client.registry, client.compileOptions)
  const map = timersOf(client)
  const reserved = !map.has(id)
  if (reserved) map.set(id, undefined as unknown as ReturnType<typeof setTimeout>)
  try {
    await client.baseStore.set(key(id), entry as never)
  } catch (e) {
    if (reserved && map.get(id) === undefined) map.delete(id)
    throw e
  }
  if (timers.get(client) !== map) return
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
  if (!client.readyAt) return
  for (const [k, v] of entries) arm(client, k.slice(9), v as unknown as Scheduled)
}
