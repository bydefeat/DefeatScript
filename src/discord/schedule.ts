import { compile } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { currentTenant } from "@/discord/sandbox"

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
  return tenant ? `${tenant.guild ?? "dm"}/${id}` : id
}

const tenantOfId = (id: string) => {
  const guild = id.slice(0, Math.max(0, id.indexOf("/")))
  return { guild: guild && guild !== "dm" ? guild : undefined }
}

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

export const schedule = async (client: DefeatClient, name: string, entry: Scheduled) => {
  const id = own(name)
  compile(entry.code, client.registry, client.compileOptions)
  await client.baseStore.set(key(id), entry as never)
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
  for (const [k, v] of await client.baseStore.list("schedule:")) arm(client, k.slice(9), v as unknown as Scheduled)
}
