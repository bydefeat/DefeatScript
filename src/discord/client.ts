import type {
  APIChannel,
  APIGuild,
  APIGuildMember,
  APIMessage,
  APIUser,
  GatewayReadyDispatchData,
} from "discord-api-types/v10"
import { type Ctx, compile, type FunctionDef, type Module, type Program, Registry, run, stdlib, then } from "@/core"
import { Cache } from "@/discord/cache"
import { loadCommands } from "@/discord/commands/loader"
import { type Command, type CompiledCommand, matchPrefix, splitCommand } from "@/discord/commands/prefix"
import { Container } from "@/discord/container"
import type { DiscordData } from "@/discord/data"
import { type EventName, eventByDispatch, events, Intents } from "@/discord/events"
import { Gateway } from "@/discord/gateway"
import { handleInteraction, notify, syncCommands } from "@/discord/interactions"
import { builtinModules } from "@/discord/modules"
import { Rest } from "@/discord/rest"
import { startSchedules, stopSchedules } from "@/discord/schedule"
import { trackInvites } from "@/discord/shared/invite"
import { snowflakeTime } from "@/discord/views"
import { memoryStore, type Store } from "@/store"

export interface Extension {
  name: string
  functions?: (FunctionDef | Module)[]
  events?: string[]
  store?: Store
  setup?: (client: DefeatClient) => void | Promise<void>
}

export const defineExtension = (extension: Extension): Extension => extension

export type DispatchListener = (event: string, data: unknown, shard: number) => void

export interface ClientOptions {
  token: string
  prefixes?: string[]
  commands?: Command[] | string
  functions?: (FunctionDef | Module)[]
  allowUnsafe?: boolean
  allowBots?: boolean
  intents?: number
  api?: string
  reconnectDelay?: number
  store?: Store
  prefixCaseInsensitive?: boolean
  shards?: number | "auto"
  timeout?: number
  respondOnEdit?: number
  restrictions?: { userIDs?: string[]; guildIDs?: string[] }
  trackInvites?: boolean
  extensions?: Extension[]
  applicationCommands?: string
  onError?: (error: unknown) => void
}

export class DefeatClient {
  readonly registry: Registry
  readonly rest: Rest
  readonly store: Store
  readonly cache = new Cache()
  readonly commands: CompiledCommand[] = []
  readonly listeners = new Set<DispatchListener>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly customEvents: Set<string>
  private readonly prefixes: (string | Program)[]
  user?: APIUser
  readyAt?: number
  readonly options: ClientOptions
  readonly gateways: Gateway[] = []

  constructor(options: ClientOptions) {
    this.options = options
    const extensions = options.extensions ?? []
    this.registry = new Registry(...stdlib, ...builtinModules)
      .replace(...extensions.flatMap((e) => e.functions ?? []))
      .add(...(options.functions ?? []))
    this.customEvents = new Set(extensions.flatMap((e) => e.events ?? []))
    this.rest = new Rest(options.token, options.api)
    this.store = options.store ?? extensions.find((e) => e.store)?.store ?? memoryStore()
    this.prefixes = (options.prefixes ?? []).map((p) =>
      p.includes("$") ? compile(p, this.registry, { allowUnsafe: options.allowUnsafe }) : p,
    )
    if (Array.isArray(options.commands)) this.addCommands(...options.commands)
  }

  get ping(): number {
    const pings = this.gateways.map((g) => g.ping).filter((p) => p >= 0)
    return pings.length ? Math.round(pings.reduce((a, b) => a + b) / pings.length) : -1
  }

  get shardCount(): number {
    return Math.max(1, this.gateways.length)
  }

  shardFor(guild: string): number {
    return Number((BigInt(guild) >> 22n) % BigInt(this.shardCount))
  }

  addCommands(...commands: Command[]): this {
    for (const command of commands) {
      try {
        const type = command.type ?? "messageCreate"
        if (!(type in events) && !this.customEvents.has(type)) throw new Error(`unknown command type "${type}"`)
        const names = [command.name, ...(command.aliases ?? [])]
          .filter((n) => n !== undefined)
          .map((n) => n.toLowerCase())
        const program = compile(command.code, this.registry, { allowUnsafe: this.options.allowUnsafe })
        this.commands.push({ command, type, names, program })
      } catch (e) {
        const where = command.path ?? command.name ?? "command"
        throw new Error(`${where}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
      }
    }
    return this
  }

  async login(): Promise<void> {
    for (const e of this.options.extensions ?? []) await e.setup?.(this)
    if (typeof this.options.commands === "string") this.addCommands(...(await loadCommands(this.options.commands)))
    const gateway = await this.rest.request<{
      url: string
      shards?: number
      session_start_limit?: { max_concurrency: number }
    }>("GET", "/gateway/bot")
    const wanted = this.options.shards
    const total = typeof wanted === "number" ? wanted : (gateway.shards ?? 1)
    const concurrency = gateway.session_start_limit?.max_concurrency ?? 1
    return new Promise<void>((resolve, reject) => {
      const ready = new Set<number>()
      for (let id = 0; id < total; id++) {
        const shard = new Gateway({
          token: this.options.token,
          intents: this.options.intents ?? this.intents(),
          url: gateway.url,
          reconnectDelay: this.options.reconnectDelay,
          shard: total > 1 ? [id, total] : undefined,
          onError: (error) => (this.readyAt ? this.report(error) : reject(error)),
          onLifecycle: (event, data) =>
            this.runAll(event, { args: [], event: data, extras: event === "debug" ? data : undefined }),
          onDispatch: (event, data) => {
            if (event === "READY") {
              this.user = (data as GatewayReadyDispatchData).user
              if (!this.readyAt && ready.add(id).size === total) {
                this.readyAt = Date.now()
                startSchedules(this).catch((e) => this.report(e))
                syncCommands(this).then(resolve, reject)
              }
            }
            try {
              this.dispatch(event, data, id)
            } catch (e) {
              this.report(e)
            }
          },
        })
        this.gateways.push(shard)
        setTimeout(() => shard.connect(), Math.floor(id / concurrency) * 5000)
      }
    })
  }

  gatewaySend(op: number, d: unknown, shard?: number): void {
    const guild = (d as { guild_id?: string } | null)?.guild_id
    const target = shard ?? (guild ? this.shardFor(guild) : undefined)
    for (const g of this.gateways) if (target === undefined || g.shardId === target) g.send(op, d)
  }

  destroy(): void {
    for (const g of this.gateways.splice(0)) g.destroy()
    stopSchedules(this)
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  private intents(): number {
    let bits: number = Intents.Guilds | Intents.GuildVoiceStates
    for (const c of this.commands) bits |= events[c.type as EventName]?.intents ?? 0
    return bits
  }

  report(error: unknown): void {
    if (this.options.onError) this.options.onError(error)
    else console.error(error)
    if (this.commands.some((c) => c.type === "error")) {
      const message = error instanceof Error ? error.message : String(error)
      for (const c of this.commands)
        if (c.type === "error") this.execute(c, { args: [], event: { message }, extras: message }, false)
    }
  }

  async fetchUser(id: string): Promise<APIUser> {
    const cached = this.cache.users.get(id)
    if (cached) return cached
    const user = await this.rest.request<APIUser>("GET", `/users/${id}`)
    if (this.cache.users.size >= 10_000) this.cache.users.delete(this.cache.users.keys().next().value as string)
    this.cache.users.set(id, user)
    return user
  }

  async fetchGuild(id: string): Promise<APIGuild & { member_count?: number; approximate_member_count?: number }> {
    return this.cache.guilds.get(id) ?? this.rest.request("GET", `/guilds/${id}?with_counts=true`)
  }

  async fetchChannel(id: string): Promise<APIChannel> {
    const cached = this.cache.channels.get(id)
    if (cached) return cached
    const channel = await this.rest.request<APIChannel>("GET", `/channels/${id}`)
    this.cache.channels.set(id, channel)
    return channel
  }

  fetchMember(guild: string, user: string): Promise<APIGuildMember> {
    return this.rest.request("GET", `/guilds/${guild}/members/${user}`)
  }

  private dispatch(event: string, data: unknown, shard = 0): void {
    for (const listener of this.listeners) listener(event, data, shard)
    const old = this.cache.previous(event, data)
    const { derived, suppress } = this.cache.derive(event, data)
    this.cache.update(event, data)
    for (const [name, payload, before] of derived) this.runAll(name, { args: [], event: payload, old: before })
    if (event === "READY") this.runAll("shardReady", { args: [], event: { shardId: shard } })
    const name = eventByDispatch.get(event)
    if (this.options.trackInvites && event === "GUILD_CREATE") this.track((data as { id: string }).id)
    if (!name || suppress) return
    if (name === "guildMemberAdd" && this.options.trackInvites) {
      const member = data as { guild_id: string; user: { id: string } }
      this.track(member.guild_id, member.user.id).finally(() => this.runAll(name, { args: [], event: data }))
      return
    }
    if (name === "messageUpdate" && this.options.respondOnEdit && (data as APIMessage).author) {
      const edited = data as APIMessage
      if (edited.edited_timestamp && Date.now() - snowflakeTime(edited.id) <= this.options.respondOnEdit)
        this.onMessage(edited, true)
    }
    if (name === "messageCreate") {
      notify(event, data)
      this.onMessage(data as APIMessage)
      return
    }
    if (name === "interactionCreate") {
      handleInteraction(this, data)
      return
    }
    const message = name === "messageUpdate" && (data as APIMessage).author ? (data as APIMessage) : undefined
    this.runAll(name, { args: [], event: data, message, old })
  }

  private track(guild: string, user?: string): Promise<void> {
    return trackInvites({ data: { client: this } } as unknown as Ctx, guild, user).catch(() => {})
  }

  private resolvePrefixes(message: APIMessage) {
    const all = this.prefixes.map((p) =>
      typeof p === "string"
        ? p
        : then(
            run(p, { data: { client: this, container: new Container(), message, event: message, args: [] } }),
            (v) => v ?? "",
          ),
    )
    return all.some((p) => p instanceof Promise) ? Promise.all(all) : (all as string[])
  }

  private onMessage(message: APIMessage, edited = false): void {
    if (message.author.id === this.user?.id) return
    const { userIDs, guildIDs } = this.options.restrictions ?? {}
    if (userIDs && !userIDs.includes(message.author.id)) return
    const guild = (message as { guild_id?: string }).guild_id
    if (guildIDs && !(guild && guildIDs.includes(guild))) return
    try {
      const routed = then(this.resolvePrefixes(message), (prefixes) =>
        this.route(message, prefixes.filter(Boolean), edited),
      )
      if (routed instanceof Promise) routed.catch((e) => this.report(e))
    } catch (e) {
      this.report(e)
    }
  }

  private route(message: APIMessage, prefixes: string[], edited: boolean): void {
    const fromBot = message.author.bot === true
    const prefix = matchPrefix(message.content, prefixes, this.options.prefixCaseInsensitive)
    const { name, args } = prefix === undefined ? { name: "", args: [] } : splitCommand(message.content, prefix)
    for (const c of this.commands) {
      if (c.type !== "messageCreate") continue
      if (fromBot && !(c.command.allowBots ?? this.options.allowBots)) continue
      if (c.command.guildOnly && !(message as { guild_id?: string }).guild_id) continue
      if (edited && (c.names.length === 0 || c.command.respondOnEdit === false)) continue
      if (c.names.length === 0) {
        this.execute(c, { message, event: message, args: message.content.split(/\s+/).filter(Boolean) })
      } else if (prefix !== undefined && c.names.includes(name)) this.execute(c, { message, event: message, args })
    }
  }

  emit(type: string, data: Omit<DiscordData, "client" | "container" | "args"> & { args?: string[] } = {}): void {
    this.runAll(type, { args: [], ...data })
  }

  private runAll(type: string, data: Omit<DiscordData, "client" | "container">): void {
    for (const c of this.commands) if (c.type === type) this.execute(c, data, type !== "error")
  }

  async execute(c: CompiledCommand, data: Omit<DiscordData, "client" | "container">, report = true): Promise<void> {
    const container = new Container()
    const runData = { ...data, command: c.command, client: this, container } satisfies DiscordData as Record<
      string,
      unknown
    >
    try {
      const signal = this.options.timeout ? AbortSignal.timeout(this.options.timeout) : undefined
      const output = await run(c.program, { data: runData, signal })
      const channel = container.channel ?? data.message?.channel_id ?? data.channel
      if (output === null || !channel) return
      container.content = output
      const payload = container.payload(channel === data.message?.channel_id ? data.message.id : undefined)
      if (!payload) return
      const sent = await this.rest.request<APIMessage>(
        "POST",
        `/channels/${channel}/messages`,
        payload,
        undefined,
        container.files,
      )
      if (container.deleteIn !== undefined) {
        const timer = setTimeout(() => {
          this.timers.delete(timer)
          this.rest.request("DELETE", `/channels/${channel}/messages/${sent.id}`).catch(() => {})
        }, container.deleteIn)
        this.timers.add(timer)
      }
    } catch (e) {
      if (runData.disableConsoleErrors) return
      if (report) this.report(e)
      else console.error(e)
    }
  }
}
