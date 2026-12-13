import { compile } from "@/core"
import type { DefeatClient } from "@/discord/client"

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
        Promise.resolve(client.store.delete(key(id)))
          .then(() => fire(client, id, entry))
          .catch((e) => client.report(e))
      },
      Math.max(0, Math.min(wait, MAX_DELAY)),
    ),
  )
}

const fire = (client: DefeatClient, id: string, entry: Scheduled) => {
  const command = { name: id, code: entry.code }
  const program = compile(entry.code, client.registry, { allowUnsafe: client.options.allowUnsafe })
  return client.execute(
    { command, type: "messageCreate", names: [], program },
    {
      args: [],
      channel: entry.channel,
      extras: id,
      event: { channel_id: entry.channel, guild_id: entry.guild, user_id: entry.user },
    },
  )
}

export const schedule = async (client: DefeatClient, id: string, entry: Scheduled) => {
  compile(entry.code, client.registry, { allowUnsafe: client.options.allowUnsafe })
  await client.store.set(key(id), entry as never)
  arm(client, id, entry)
}

export const cancelSchedule = async (client: DefeatClient, id: string) => {
  clearTimeout(timersOf(client).get(id))
  timersOf(client).delete(id)
  return client.store.delete(key(id))
}

export const scheduled = async (client: DefeatClient, id: string) =>
  (await client.store.get(key(id))) as Scheduled | undefined

export const stopSchedules = (client: DefeatClient) => {
  for (const timer of timersOf(client).values()) clearTimeout(timer)
  timers.delete(client)
}

export const startSchedules = async (client: DefeatClient) => {
  for (const [k, v] of await client.store.list("schedule:")) arm(client, k.slice(9), v as unknown as Scheduled)
}
