import type { FSWatcher } from "node:fs"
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
  formatTrace,
  type MaybePromise,
  type Module,
  type NetPolicy,
  type Program,
  Registry,
  Resources,
  type RunOptions,
  run,
  stdlib,
  type TraceEvent,
  then,
} from "@/core"
import { Cache } from "@/discord/cache"
import { loadCommands } from "@/discord/commands/loader"
import { type Command, type CompiledCommand, matchPrefix, splitCommand } from "@/discord/commands/prefix"
import { watchCommands } from "@/discord/commands/watch"
import { Container } from "@/discord/container"
import type { DiscordData } from "@/discord/data"
import { type EventName, eventByDispatch, events, Intents } from "@/discord/events"
import { withRun } from "@/discord/failures"
import { Gateway } from "@/discord/gateway"
import { handleInteraction, notify, stopWaiting, syncCommands } from "@/discord/interactions"
import { type Locales, loadLocales } from "@/discord/locales"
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
import { createTracer, readEnv, type Tracer, type TraceSettings } from "@/discord/trace"
import { snowflakeTime } from "@/discord/views"
import { destroyVoice } from "@/discord/voice"
import { memoryStore, type Store } from "@/store"

export interface Extension {
  name: string
  functions?: (FunctionDef | Module)[]
  events?: string[]
  store?: Store
  overrides?: string[]
  setup?: (client: DefeatClient) => void | Promise<void>
  destroy?: (client: DefeatClient) => void | Promise<void>
}

const GUILD_EVENTS = new Set(["guildCreate", "guildUpdate", "guildDelete", "guildAvailable", "guildUnavailable"])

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

const dmOf = (data: Record<string, unknown>): string | undefined => {
  for (const source of [data.message, data.interaction, data.event]) {
    const id = (source as { channel_id?: unknown } | undefined)?.channel_id
    if (typeof id === "string") return id
  }
  return undefined
}

export const defineExtension = (extension: Extension): Extension => extension

export type DispatchListener = (event: string, data: unknown, shard: number) => void

export type VoiceGuard = (guild: string) => string | undefined

export interface ClientOptions {
  token: string
  prefixes?: string[]
  commands?: Command[] | string
  functions?: (FunctionDef | Module)[]
  allowUnsafe?: boolean
  allowPrivateNetwork?: boolean
  sandbox?: boolean
  allowBots?: boolean
  intents?: number
  api?: string
  reconnectDelay?: number
  store?: Store
  prefixCaseInsensitive?: boolean
  shards?: number | "auto"
  timeout?: number
  memoryLimit?: number
  respondOnEdit?: number
  restrictions?: { userIDs?: string[]; guildIDs?: string[] }
  trackInvites?: boolean
  extensions?: Extension[]
  applicationCommands?: string
  onError?: (error: unknown) => void
  tenantLimits?: Partial<TenantLimits>
  onRateLimit?: (info: RateLimitInfo) => void
  loginTimeout?: number
  trace?: boolean | TraceSettings
  locales?: string | Locales
  defaultLocale?: string
  watch?: boolean
}

export class DefeatClient {
  readonly registry: Registry
  readonly rest: Rest
  readonly quotas: Quotas
  readonly baseStore: Store
  readonly locales: Locales
  private readonly tenantStores = new Map<string, Store>()
  readonly cache = new Cache()
  readonly commands: CompiledCommand[] = []
  readonly listeners = new Set<DispatchListener>()
  readonly voiceGuards = new Set<VoiceGuard>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  readonly scriptTimers = new Resources()
  private readonly tenantResources = new Map<string, Resources>()
  private lifetime = new AbortController()
  private readonly customEvents: Set<string>
  private readonly prefixes: (string | Program)[]
  user?: APIUser
  readyAt?: number
  private readyRan = false
  private loggingIn?: Promise<void>
  private readonly started: Extension[] = []
  readonly options: ClientOptions
  readonly gateways: Gateway[] = []
  private readonly tracer?: Tracer
  private watcher?: FSWatcher

  constructor(options: ClientOptions) {
    this.options = options
    this.locales = loadLocales(options.locales)
    this.tracer = createTracer(options.trace)
    const extensions = options.extensions ?? []
    const registry = new Registry(...stdlib, ...builtinModules)
    for (const e of extensions) {
      const fns = e.functions ?? []
      const shadowed = fns
        .flatMap((f) => ("functions" in f ? f.functions : [f]))
        .map((f) => f.name)
        .filter((name) => registry.get(name) && !e.overrides?.includes(name))
      if (shadowed.length)
        this.report(
          new DefeatError(
            `Extension ${e.name} replaces ${shadowed.join(", ")} without listing ${shadowed.length > 1 ? "them" : "it"} in overrides`,
          ),
        )
      registry.replace(...fns)
    }
    this.registry = registry.add(...(options.functions ?? []))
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

  replaceFileCommands(commands: Command[], path?: string): void {
    const compiled = this.compileCommands(commands)
    const kept = this.commands.filter((x) => (path === undefined ? !x.command.path : x.command.path !== path))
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

  login(): Promise<void> {
    const signal = this.lifetime.signal
    this.loggingIn ??= this.connect(signal).catch((e) => {
      if (!signal.aborted) this.destroy()
      throw e
    })
    return this.loggingIn
  }

  private async connect(signal: AbortSignal): Promise<void> {
    const destroyed = () => new Error("The client was destroyed while logging in")
    if (typeof this.options.token !== "string" || !this.options.token.trim())
      throw new DefeatError(
        "No bot token: pass token, for example token: process.env.DISCORD_TOKEN, and set it in .env",
      )
    for (const e of this.options.extensions ?? []) {
      await e.setup?.(this)
      if (signal.aborted) {
        await e.destroy?.(this)
        throw destroyed()
      }
      this.started.push(e)
    }
    if (typeof this.options.commands === "string") {
      this.replaceFileCommands(await loadCommands(this.options.commands))
      if (this.options.watch ?? readEnv("DEFEAT_WATCH") === "1") {
        this.watcher?.close()
        this.watcher = watchCommands(this, this.options.commands)
      }
    }
    const gateway = await this.rest.request<{
      url: string
      shards?: number
      session_start_limit?: { max_concurrency: number }
    }>("GET", "/gateway/bot")
    if (signal.aborted) throw destroyed()
    const wanted = this.options.shards
    const total = typeof wanted === "number" ? wanted : (gateway.shards ?? 1)
    const concurrency = gateway.session_start_limit?.max_concurrency ?? 1
    return new Promise<void>((resolve, reject) => {
      const ready = new Set<number>()
      const wait = (this.options.loginTimeout ?? 120_000) + Math.floor((total - 1) / concurrency) * 5000
      const timer = setTimeout(() => {
        this.timers.delete(timer)
        reject(new Error(`No READY from ${total - ready.size} of ${total} shard(s) within ${wait} ms`))
      }, wait)
      this.timers.add(timer)
      signal.addEventListener("abort", () => reject(destroyed()), { once: true })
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
                clearTimeout(timer)
                this.timers.delete(timer)
                syncCommands(this)
                  .catch((e) => this.report(e))
                  .then(() => resolve())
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
        const wave = setTimeout(
          () => {
            this.timers.delete(wave)
            shard.connect()
          },
          Math.floor(id / concurrency) * 5000,
        )
        this.timers.add(wave)
      }
    })
  }

  get store(): Store {
    const tenant = this.options.sandbox ? currentTenant() : undefined
    if (!tenant) return this.baseStore
    const id = tenantKey(tenant)
    const known = this.tenantStores.get(id)
    if (known) return known
    const store = this.quotas.limitStore(tenantStore(this.baseStore, tenant), tenant)
    if (this.tenantStores.size >= 1000) this.tenantStores.delete(this.tenantStores.keys().next().value as string)
    this.tenantStores.set(id, store)
    return store
  }

  get compileOptions(): CompileOptions {
    return { allowUnsafe: !this.options.sandbox && this.options.allowUnsafe, sandbox: this.options.sandbox }
  }

  runScript(program: Program, data: Record<string, unknown>): MaybePromise<string | null> {
    const options = this.runOptions(data)
    const printed = this.traceRun(program, data, options)
    if (!printed) return this.runPlain(program, data, options)
    let result: MaybePromise<string | null>
    try {
      result = this.runPlain(program, data, options)
    } catch (e) {
      printed()
      throw e
    }
    if (result instanceof Promise) result.then(printed, printed)
    else printed()
    return result
  }

  private traceRun(program: Program, data: Record<string, unknown>, options: RunOptions): (() => void) | undefined {
    const tracer = this.tracer
    if (!tracer) return undefined
    const command = data.command as Command | undefined
    const slash = (data.interaction as { data?: { name?: unknown } } | undefined)?.data?.name
    const type = command ? (command.type ?? "messageCreate") : typeof slash === "string" ? "slash" : "prefix"
    const name = command?.name ?? (typeof slash === "string" ? slash : type)
    if (!tracer.wants(name, type)) return undefined
    const events: TraceEvent[] | undefined = tracer.console ? [] : undefined
    let done = false
    const print = (list: TraceEvent[]) => console.log(formatTrace(list, { source: () => program.source }))
    options.trace = {
      command: name,
      file: command?.path,
      secrets: [this.options.token],
      emit: (event) => {
        tracer.emit(event)
        if (!events) return
        if (done) print([event])
        else events.push(event)
      },
    }
    if (!events) return undefined
    return () => {
      done = true
      if (events.length) print(events.splice(0))
    }
  }

  private runPlain(program: Program, data: Record<string, unknown>, options: RunOptions): MaybePromise<string | null> {
    if (!this.options.sandbox) return withRun(() => run(program, options))
    const tenant = this.tenantOf(data)
    options.enter = () => {
      const leave = this.quotas.enter(tenant)
      try {
        this.quotas.timerTick(tenant)
      } catch (e) {
        leave()
        throw e
      }
      return leave
    }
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

  tenantOf(data: Record<string, unknown>, type?: string): Tenant {
    const given = data.tenant as Tenant | undefined
    if (given) return given
    const guild = guildOf(data, type ?? (data.command as Command | undefined)?.type)
    return guild ? { guild } : { guild: undefined, dm: dmOf(data) }
  }

  gatewaySend(op: number, d: unknown, shard?: number): void {
    const tenant = this.options.sandbox ? currentTenant() : undefined
    if (tenant) {
      checkGateway(tenant, op, d, (id) => this.cache.raw.channels.get(id)?.guild_id)
      this.quotas.gatewayCommand(tenant)
    }
    const guild = (d as { guild_id?: string } | null)?.guild_id
    const target = shard ?? (guild ? this.shardFor(guild) : undefined)
    for (const g of this.gateways) if (target === undefined || g.shardId === target) g.send(op, d)
  }

  destroy(): void {
    for (const e of this.started.splice(0))
      try {
        const result = e.destroy?.(this)
        if (result instanceof Promise) result.catch((error) => this.report(error))
      } catch (error) {
        this.report(error)
      }
    this.loggingIn = undefined
    this.watcher?.close()
    this.watcher = undefined
    for (const g of this.gateways.splice(0)) g.destroy()
    stopSchedules(this)
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.scriptTimers.clearAll()
    for (const r of this.tenantResources.values()) r.clearAll()
    this.tenantResources.clear()
    destroyVoice(this)
    stopWaiting(this)
    this.tracer?.flush()
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.readyAt = undefined
    this.readyRan = false
  }

  get netPolicy(): NetPolicy {
    return { ...defaultNet, allowPrivate: !!this.options.allowPrivateNetwork }
  }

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

  runOptions(data: Record<string, unknown>): RunOptions {
    return {
      data,
      resources: this.resourcesFor(data),
      onError: (e) => this.report(e),
      net: this.netPolicy,
      signal: this.lifetime.signal,
      timeout: this.options.timeout ?? (this.options.sandbox ? 60_000 : undefined),
      memoryLimit: this.options.memoryLimit ?? (this.options.sandbox ? 32_000_000 : undefined),
    }
  }

  private intents(): number {
    let bits: number = Intents.Guilds | Intents.GuildVoiceStates
    for (const c of this.commands) bits |= events[c.type as EventName]?.intents ?? 0
    return bits
  }

  report(error: unknown): void {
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
