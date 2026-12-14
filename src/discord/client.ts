import type {
  APIChannel,
  APIGuild,
  APIGuildMember,
  APIMessage,
  APIUser,
  GatewayReadyDispatchData,
} from "discord-api-types/v10"
import {
  type CompileOptions,
  type Ctx,
  compile,
  DefeatError,
  defaultNet,
  type FunctionDef,
  type MaybePromise,
  type Module,
  type NetPolicy,
  type Program,
  Registry,
  Resources,
  type RunOptions,
  run,
  stdlib,
  then,
} from "@/core"
import { Cache } from "@/discord/cache"
import { loadCommands } from "@/discord/commands/loader"
import { type Command, type CompiledCommand, matchPrefix, splitCommand } from "@/discord/commands/prefix"
import { Container } from "@/discord/container"
import type { DiscordData } from "@/discord/data"
import { type EventName, eventByDispatch, events, Intents } from "@/discord/events"
import { withRun } from "@/discord/failures"
import { Gateway } from "@/discord/gateway"
import { handleInteraction, notify, stopWaiting, syncCommands } from "@/discord/interactions"
import { builtinModules } from "@/discord/modules"
import { Quotas, type TenantLimits } from "@/discord/quota"
import { type RateLimitInfo, Rest } from "@/discord/rest"
import {
  asFramework,
  checkGateway,
  checkRequest,
  currentTenant,
  type Tenant,
  tenantKey,
  tenantStore,
  withTenant,
} from "@/discord/sandbox"
import { startSchedules, stopSchedules } from "@/discord/schedule"
import { trackInvites } from "@/discord/shared/invite"
import { snowflakeTime } from "@/discord/views"
import { destroyVoice } from "@/discord/voice"
import { memoryStore, type Store } from "@/store"

export interface Extension {
  name: string
  functions?: (FunctionDef | Module)[]
  events?: string[]
  store?: Store
  setup?: (client: DefeatClient) => void | Promise<void>
}

/** Events whose data is the guild itself: its ID is the event's id. */
const GUILD_EVENTS = new Set(["guildCreate", "guildUpdate", "guildDelete", "guildAvailable", "guildUnavailable"])

/** The guild an event belongs to: its message's, the event's own, or its guild object's. */
const guildOf = (data: Record<string, unknown>, type?: string): string | undefined => {
  if (type && GUILD_EVENTS.has(type)) {
    const id = (data.event as { id?: unknown } | undefined)?.id
    if (typeof id === "string") return id
  }
  for (const source of [data.message, data.interaction, data.event]) {
    const s = source as { guild_id?: unknown; guild?: { id?: unknown } } | undefined
    const id = s?.guild_id ?? s?.guild?.id
    if (typeof id === "string") return id
  }
  return undefined
}

/** The DM channel an event without a guild happened in. */
const dmOf = (data: Record<string, unknown>): string | undefined => {
  for (const source of [data.message, data.interaction, data.event]) {
    const id = (source as { channel_id?: unknown } | undefined)?.channel_id
    if (typeof id === "string") return id
  }
  return undefined
}

export const defineExtension = (extension: Extension): Extension => extension

export type DispatchListener = (event: string, data: unknown, shard: number) => void

export interface ClientOptions {
  token: string
  prefixes?: string[]
  commands?: Command[] | string
  functions?: (FunctionDef | Module)[]
  allowUnsafe?: boolean
  /**
   * Let scripts reach loopback, private and link-local addresses ($httpRequest, $ws, image and audio
   * URLs). Off by default: a script could otherwise read cloud metadata or the host's own services.
   */
  allowPrivateNetwork?: boolean
  /**
   * Run every script as if each guild had its own bot: Discord requests, gateway commands, guild
   * arguments and stored variables are confined to the guild the script runs for. Unsafe functions
   * and admin functions (the bot's profile, status, global commands, destroy) are refused at compile
   * time. Meant for bots that run code written by the servers they are in.
   */
  sandbox?: boolean
  allowBots?: boolean
  intents?: number
  api?: string
  reconnectDelay?: number
  store?: Store
  prefixCaseInsensitive?: boolean
  shards?: number | "auto"
  /** Milliseconds one script run may take. Timers and $async code get the same budget for every run of theirs. */
  timeout?: number
  respondOnEdit?: number
  restrictions?: { userIDs?: string[]; guildIDs?: string[] }
  trackInvites?: boolean
  extensions?: Extension[]
  applicationCommands?: string
  onError?: (error: unknown) => void
  /**
   * Under sandbox: what each guild (and each DM) may use, so one server cannot take the bot's shared
   * capacity from the others. Defaults: 300 Discord requests a minute, 25 runs at once, 10 000 stored
   * keys and 10 MB of them. Infinity turns a limit off.
   */
  tenantLimits?: Partial<TenantLimits>
  /** Told of every rate limit Discord answers with (429), for logs and metrics */
  onRateLimit?: (info: RateLimitInfo) => void
}

export class DefeatClient {
  readonly registry: Registry
  readonly rest: Rest
  /** Under sandbox: each guild's use of its tenantLimits */
  readonly quotas: Quotas
  /** The store as configured; scripts see it through store, which is per guild under sandbox. */
  readonly baseStore: Store
  private readonly tenantStores = new Map<string, Store>()
  readonly cache = new Cache()
  readonly commands: CompiledCommand[] = []
  readonly listeners = new Set<DispatchListener>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  /** Timers and sockets of this client's scripts, cleared by destroy() */
  readonly scriptTimers = new Resources()
  /** Under sandbox: each tenant's timers and sockets */
  private readonly tenantResources = new Map<string, Resources>()
  /** Aborted by destroy(): ends every running script, $wait and timer of this client. */
  private lifetime = new AbortController()
  private readonly customEvents: Set<string>
  private readonly prefixes: (string | Program)[]
  user?: APIUser
  readyAt?: number
  private readyRan = false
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
    this.rest.onRateLimit = options.onRateLimit
    this.rest.onWarning = (message) => this.report(new DefeatError(message))
    this.quotas = new Quotas(options.tenantLimits)
    this.baseStore = options.store ?? extensions.find((e) => e.store)?.store ?? memoryStore()
    if (options.sandbox) {
      this.rest.onInvalid = () => {
        const tenant = currentTenant()
        if (tenant) this.quotas.invalid(tenant)
      }
      this.rest.guard = (method, path, body) => {
        const tenant = currentTenant()
        if (!tenant) return undefined
        this.quotas.request(tenant)
        return checkRequest(this, tenant, method, path, body)
      }
    }
    this.prefixes = (options.prefixes ?? []).map((p) =>
      p.includes("$") ? compile(p, this.registry, this.compileOptions) : p,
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
    this.commands.push(...this.compileCommands(commands))
    return this
  }

  /** Replaces every command loaded from files at once, keeping the old ones when any new one fails to compile. */
  replaceFileCommands(commands: Command[]): void {
    const compiled = this.compileCommands(commands)
    const kept = this.commands.filter((x) => !x.command.path)
    this.commands.splice(0, this.commands.length, ...kept, ...compiled)
  }

  private compileCommands(commands: Command[]): CompiledCommand[] {
    const out: CompiledCommand[] = []
    for (const command of commands) {
      try {
        const type = command.type ?? "messageCreate"
        if (!(type in events) && !this.customEvents.has(type)) throw new Error(`unknown command type "${type}"`)
        const names = [command.name, ...(command.aliases ?? [])]
          .filter((n) => n !== undefined)
          .map((n) => n.toLowerCase())
        const program = compile(command.code, this.registry, this.compileOptions)
        out.push({ command, type, names, program })
      } catch (e) {
        const where = command.path ?? command.name ?? "command"
        throw new Error(`${where}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
      }
    }
    return out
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

  /** The store scripts use: under sandbox, the current guild's own part of it. */
  get store(): Store {
    const tenant = this.options.sandbox ? currentTenant() : undefined
    if (!tenant) return this.baseStore
    const id = tenantKey(tenant)
    const known = this.tenantStores.get(id)
    if (known) return known
    const store = this.quotas.limitStore(tenantStore(this.baseStore, tenant), tenant)
    // views are cheap to make again: keep the map from growing with every DM channel
    if (this.tenantStores.size >= 1000) this.tenantStores.delete(this.tenantStores.keys().next().value as string)
    this.tenantStores.set(id, store)
    return store
  }

  /** How this client compiles scripts: sandbox refuses unsafe and admin functions. */
  get compileOptions(): CompileOptions {
    return { allowUnsafe: !this.options.sandbox && this.options.allowUnsafe, sandbox: this.options.sandbox }
  }

  /** Runs a program for an event the way every script of this client runs: options, and the sandbox tenant. */
  runScript(program: Program, data: Record<string, unknown>): MaybePromise<string | null> {
    const options = this.runOptions(data)
    if (!this.options.sandbox) return withRun(() => run(program, options))
    const tenant = this.tenantOf(data)
    return withTenant(tenant, () => {
      const leave = this.quotas.enter(tenant)
      let result: MaybePromise<string | null>
      try {
        result = withRun(() => run(program, options))
      } catch (e) {
        leave()
        throw e
      }
      if (result instanceof Promise) result.then(leave, leave)
      else leave()
      return result
    })
  }

  /** The sandbox tenant of an event: the one its data names (schedules), else the guild it belongs to. */
  tenantOf(data: Record<string, unknown>, type?: string): Tenant {
    const given = data.tenant as Tenant | undefined
    if (given) return given
    const guild = guildOf(data, type ?? (data.command as Command | undefined)?.type)
    return guild ? { guild } : { guild: undefined, dm: dmOf(data) }
  }

  gatewaySend(op: number, d: unknown, shard?: number): void {
    const tenant = this.options.sandbox ? currentTenant() : undefined
    if (tenant) checkGateway(tenant, op, d)
    const guild = (d as { guild_id?: string } | null)?.guild_id
    const target = shard ?? (guild ? this.shardFor(guild) : undefined)
    for (const g of this.gateways) if (target === undefined || g.shardId === target) g.send(op, d)
  }

  destroy(): void {
    for (const g of this.gateways.splice(0)) g.destroy()
    stopSchedules(this)
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.scriptTimers.clearAll()
    for (const r of this.tenantResources.values()) r.clearAll()
    this.tenantResources.clear()
    destroyVoice(this)
    stopWaiting(this)
    this.lifetime.abort()
    this.lifetime = new AbortController()
    // login() may be called again: its READY must start schedules and run clientReady again
    this.readyAt = undefined
    this.readyRan = false
  }

  /** What this client's scripts may reach over the network. */
  get netPolicy(): NetPolicy {
    return { ...defaultNet, allowPrivate: !!this.options.allowPrivateNetwork }
  }

  /**
   * Timers and sockets a run registers in. Under sandbox every guild has its own, so one guild can
   * neither clear nor overwrite another's named timers or reach its sockets.
   */
  resourcesFor(data: Record<string, unknown>): Resources {
    if (!this.options.sandbox) return this.scriptTimers
    const tenant = (data.tenant as Tenant | undefined) ?? currentTenant() ?? this.tenantOf(data)
    const key = tenantKey(tenant)
    let resources = this.tenantResources.get(key)
    if (!resources) {
      resources = new Resources()
      this.tenantResources.set(key, resources)
    }
    return resources
  }

  /** Options every script run of this client shares: its resources, error reporting, network policy and time limit. */
  runOptions(data: Record<string, unknown>): RunOptions {
    return {
      data,
      resources: this.resourcesFor(data),
      onError: (e) => this.report(e),
      net: this.netPolicy,
      signal: this.lifetime.signal,
      // under sandbox one guild's run must not hold the bot for ever: a minute unless set (0 turns it off)
      timeout: this.options.timeout ?? (this.options.sandbox ? 60_000 : undefined),
    }
  }

  private intents(): number {
    let bits: number = Intents.Guilds | Intents.GuildVoiceStates
    for (const c of this.commands) bits |= events[c.type as EventName]?.intents ?? 0
    return bits
  }

  report(error: unknown): void {
    // the owner's handler and error commands run as the framework, not as the script that failed
    asFramework(() => this.reportNow(error))
  }

  private reportNow(error: unknown): void {
    try {
      if (this.options.onError) this.options.onError(error)
      else console.error(error)
    } catch (e) {
      console.error(e)
    }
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
    this.cache.rememberChannel(channel)
    return channel
  }

  fetchMember(guild: string, user: string): Promise<APIGuildMember> {
    return this.rest.request("GET", `/guilds/${guild}/members/${user}`)
  }

  private dispatch(event: string, data: unknown, shard = 0): void {
    const old = this.cache.previous(event, data)
    const { derived, suppress } = this.cache.derive(event, data)
    this.cache.update(event, data)
    // one broken listener (an extension) must not stop the cache or the other listeners and commands
    for (const listener of this.listeners) {
      try {
        listener(event, data, shard)
      } catch (e) {
        this.report(e)
      }
    }
    for (const [name, payload, before] of derived) this.runAll(name, { args: [], event: payload, old: before })
    if (event === "READY") this.runAll("shardReady", { args: [], event: { shardId: shard } })
    const name = eventByDispatch.get(event)
    if (this.options.trackInvites && event === "GUILD_CREATE") this.track((data as { id: string }).id)
    if (!name || suppress) return
    if (name === "clientReady") {
      // READY comes once per shard and again after every re-identify, clientReady runs once when all are up
      if (!this.readyAt || this.readyRan) return
      this.readyRan = true
    }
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
      notify(this, event, data)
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
            this.runScript(p, { client: this, container: new Container(), message, event: message, args: [] }),
            (v) => v ?? "",
          ),
    )
    return all.some((p) => p instanceof Promise) ? Promise.all(all) : (all as string[])
  }

  /** Whether options.restrictions let this user, in this guild, use the bot. */
  allowed(user: string | undefined, guild: string | undefined): boolean {
    const { userIDs, guildIDs } = this.options.restrictions ?? {}
    if (userIDs && !(user && userIDs.includes(user))) return false
    return !guildIDs || !!(guild && guildIDs.includes(guild))
  }

  private onMessage(message: APIMessage, edited = false): void {
    if (message.author.id === this.user?.id) return
    if (!this.allowed(message.author.id, (message as { guild_id?: string }).guild_id)) return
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
    if (this.options.sandbox) runData.tenant = this.tenantOf(runData, c.type)
    // under sandbox the reply and its timed delete are the script's own requests, confined like the rest
    const confined = <T>(fn: () => T): T => (this.options.sandbox ? withTenant(runData.tenant as Tenant, fn) : fn())
    try {
      const output = await this.runScript(c.program, runData)
      const channel = container.channel ?? data.message?.channel_id ?? data.channel
      if (output === null || !channel) return
      container.content = output
      const payload = container.payload(channel === data.message?.channel_id ? data.message.id : undefined)
      if (!payload) return
      const sent = await confined(() =>
        this.rest.request<APIMessage>("POST", `/channels/${channel}/messages`, payload, undefined, container.files),
      )
      if (container.deleteIn !== undefined) {
        const timer = setTimeout(() => {
          this.timers.delete(timer)
          confined(() => this.rest.request("DELETE", `/channels/${channel}/messages/${sent.id}`)).catch(() => {})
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
