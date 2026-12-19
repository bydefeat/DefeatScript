import type { APIMessage, APIUser } from "discord-api-types/v10"
import type { Ctx, MaybePromise, Program } from "@/core"
import type { DefeatClient } from "@/discord/client"
import type { Command } from "@/discord/commands/prefix"
import { findSlash, hasSlashCommands, loadSlashCommands, slashJSON } from "@/discord/commands/slash"
import { Container, forEdit } from "@/discord/container"
import { type DiscordData, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { currentTenant, withTenant } from "@/discord/sandbox"

export interface Comp {
  type: number
  custom_id?: string
  components?: Comp[]
  component?: Comp
  accessory?: Comp
  disabled?: boolean
  value?: unknown
  values?: string[]
  options?: Record<string, unknown>[]
  [key: string]: unknown
}

export interface Option {
  name: string
  type: number
  value?: string | number | boolean
  focused?: boolean
  options?: Option[]
}

export interface Interaction {
  id: string
  application_id: string
  type: number
  token: string
  guild_id?: string
  channel_id?: string
  locale?: string
  context?: number
  authorizing_integration_owners?: Record<string, string>
  member?: Record<string, unknown> & { user?: APIUser }
  user?: APIUser
  message?: APIMessage
  data?: {
    id?: string
    name?: string
    type?: number
    guild_id?: string
    custom_id?: string
    component_type?: number
    values?: string[]
    options?: Option[]
    components?: Comp[]
    target_id?: string
    resolved?: {
      users?: Record<string, APIUser>
      members?: Record<string, Record<string, unknown>>
      messages?: Record<string, APIMessage>
      attachments?: Record<string, { url: string }>
    }
  }
}

export interface Build {
  choices: { name: string; value: string }[]
  modal?: { custom_id: string; title: string; components: Comp[] }
  followUp?: boolean
  update?: boolean
  withResponse?: boolean
  row?: Comp
  box?: Comp
  section?: Comp
  label?: Comp
  gallery?: Comp
  collapsible?: Comp
  menu?: Comp
}

const builds = new WeakMap<Container, Build>()
interface Ack {
  replied?: boolean
  deferred?: boolean
  thinking?: boolean
  queue?: Promise<unknown>
}

const acks = new WeakMap<Interaction, Ack>()

export const serial = <T>(i: Interaction, fn: () => Promise<T>): Promise<T> => {
  const a = ack(i)
  const run = (a.queue ?? Promise.resolve()).then(fn, fn)
  a.queue = run.catch(() => {})
  return run
}

export const buildOf = (container: Container): Build => {
  const b = builds.get(container) ?? { choices: [] }
  builds.set(container, b)
  return b
}

export const build = (ctx: Ctx): Build => buildOf(discord(ctx).container)

export const ack = (i: Interaction): Ack => {
  const a = acks.get(i) ?? {}
  acks.set(i, a)
  return a
}

export const interactionOf = (ctx: Ctx) => discord(ctx).interaction as Interaction | undefined
export const repliable = (i: Interaction) => i.type === 2 || i.type === 3 || i.type === 5
export const canModal = (i: Interaction) => i.type === 2 || i.type === 3
export const webhook = (i: Interaction) => `/webhooks/${i.application_id}/${i.token}`

export const callback = <T = unknown>(
  client: DefeatClient,
  i: Interaction,
  type: number,
  data?: unknown,
  container?: Container,
  query = "",
) =>
  client.rest.request<T>(
    "POST",
    `/interactions/${i.id}/${i.token}/callback${query}`,
    data === undefined ? { type } : { type, data },
    undefined,
    container?.files,
  )

const respond = (client: DefeatClient, i: Interaction, c: Container): Promise<APIMessage | undefined> =>
  serial(i, () => respondNow(client, i, c))

async function respondNow(client: DefeatClient, i: Interaction, c: Container): Promise<APIMessage | undefined> {
  const b = buildOf(c)
  const a = ack(i)
  if (i.type === 4) {
    if (b.choices.length) await callback(client, i, 8, { choices: b.choices })
    return
  }
  if (b.modal && !a.replied && !a.deferred && canModal(i)) {
    a.replied = true
    await callback(client, i, 9, b.modal)
    return
  }
  const payload = c.payload()
  if (!payload || !repliable(i)) return
  if (b.followUp && (a.deferred || a.replied)) {
    a.thinking = false
    return client.rest.request("POST", webhook(i), payload, undefined, c.files)
  }
  if (a.deferred || a.replied) {
    a.thinking = false
    return client.rest.request("PATCH", `${webhook(i)}/messages/@original`, forEdit(payload), undefined, c.files)
  }
  a.replied = true
  const res = await callback<{ resource?: { message?: APIMessage } } | undefined>(
    client,
    i,
    b.update && (i.type === 3 || (i.type === 5 && i.message)) ? 7 : 4,
    payload,
    c,
    b.withResponse ? "?with_response=true" : "",
  )
  return res?.resource?.message
}

export async function send(ctx: Ctx): Promise<APIMessage | undefined> {
  const data = discord(ctx)
  const i = data.interaction as Interaction | undefined
  const container = data.container
  data.container = new Container()
  if (!i) return
  return respond(data.client, i, container).catch(failed(undefined))
}

async function execute(client: DefeatClient, program: Program, i: Interaction, command?: Command) {
  const data: DiscordData = { client, container: new Container(), interaction: i, event: i, args: [], command }
  try {
    const output = await client.runScript(program, data as unknown as Record<string, unknown>)
    if (output !== null) {
      data.container.content = output
      const tenant = client.options.sandbox ? client.tenantOf(data as unknown as Record<string, unknown>) : undefined
      const reply = () => respond(client, i, data.container)
      await (tenant ? withTenant(tenant, reply) : reply())
    }
  } catch (e) {
    client.report(e)
  }
}

type Waiter = (event: string, data: unknown) => void
const allWaiters = new WeakMap<DefeatClient, Set<Waiter>>()
const waitersOf = (client: DefeatClient): Set<Waiter> => {
  let set = allWaiters.get(client)
  if (!set) {
    set = new Set()
    allWaiters.set(client, set)
  }
  return set
}

const STOP = "\u0000stop"

export const userOf = (d: { member?: { user?: { id?: string } }; user?: { id?: string }; author?: { id?: string } }) =>
  d.member?.user?.id ?? d.user?.id ?? d.author?.id

export const watchesComponent = (client: DefeatClient, i: Interaction, message: string) =>
  i.type === 3 && i.message?.id === message && client.allowed(userOf(i), i.guild_id ?? undefined)

export const watchesMessage = (client: DefeatClient, m: APIMessage & { guild_id?: string }, channel: string) =>
  m.channel_id === channel && m.author?.id !== client.user?.id && client.allowed(m.author?.id, m.guild_id ?? undefined)

export function stopWaiting(client: DefeatClient): void {
  for (const w of [...waitersOf(client)]) w(STOP, undefined)
}

export function notify(client: DefeatClient, event: string, data: unknown): void {
  const waiters = allWaiters.get(client)
  if (waiters) for (const w of [...waiters]) w(event, data)
}

export function listen<T>(
  client: DefeatClient,
  event: string,
  fn: (data: T | undefined) => MaybePromise<unknown>,
): () => void {
  const waiters = waitersOf(client)
  const tenant = currentTenant()
  const run = (d: T | undefined) => (tenant ? withTenant(tenant, () => fn(d)) : fn(d))
  let queue: Promise<unknown> = Promise.resolve()
  const stop = () => {
    waiters.delete(waiter)
  }
  const waiter: Waiter = (e, d) => {
    if (e === STOP) {
      stop()
      queue = queue.then(() => run(undefined)).catch(() => {})
      return
    }
    if (e !== event) return
    const where = d as { guild_id?: string; channel_id?: string } | null
    if (tenant && (where?.guild_id ?? undefined) !== tenant.guild) return
    if (tenant && !tenant.guild && (where?.channel_id ?? undefined) !== tenant.dm) return
    queue = queue.then(() => (waiters.has(waiter) ? run(d as T) : undefined)).catch(() => {})
  }
  waiters.add(waiter)
  return stop
}

export function waitEvent<T>(
  client: DefeatClient,
  event: string,
  test: (data: T) => MaybePromise<boolean>,
  ms: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const done = (value?: T) => {
      stop()
      clearTimeout(timer)
      resolve(value)
    }
    const stop = listen<T>(client, event, async (d) => {
      if (d === undefined) return done()
      if (await test(d)) done(d)
    })
    const timer = setTimeout(done, Math.max(0, Math.min(ms, 2 ** 31 - 1)))
  })
}

export function handleInteraction(client: DefeatClient, raw: unknown): void {
  const i = raw as Interaction
  notify(client, "INTERACTION_CREATE", i)
  if (!client.allowed(i.member?.user?.id ?? i.user?.id, i.guild_id)) return
  if (i.type === 2 || i.type === 4) {
    const slash = findSlash(client, i.data)
    if (slash) void execute(client, slash.program, i)
  }
  for (const c of client.commands) {
    if (c.type !== "interactionCreate") continue
    if (!c.command.name || c.command.name === i.data?.custom_id) void execute(client, c.program, i, c.command)
  }
}

export async function syncCommands(client: DefeatClient): Promise<void> {
  const dir = client.options.applicationCommands
  if (!dir) return
  await loadSlashCommands(client, dir)
  if (hasSlashCommands(client))
    await client.rest.request("PUT", `/applications/${client.user?.id}/commands`, slashJSON(client, "global"))
}

export const registerGuildCommands = (client: DefeatClient, guild: string) =>
  client.rest.request<unknown[]>(
    "PUT",
    `/applications/${client.user?.id}/guilds/${guild}/commands`,
    slashJSON(client, "guild"),
  )
