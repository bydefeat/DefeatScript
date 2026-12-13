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
import { trackInvites } from "@/discord/modules/invite"
import { Rest } from "@/discord/rest"
import { startSchedules } from "@/discord/schedule"
import { snowflakeTime } from "@/discord/views"
import { memoryStore, type Store } from "@/store"

export interface Extension {
  name: string
  functions?: (FunctionDef | Module)[]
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
  private readonly prefixes: (string | Program)[]
  user?: APIUser
  readyAt?: number
  readonly options: ClientOptions
  private gateway?: Gateway

  constructor(options: ClientOptions) {
    this.options = options
    const extensions = options.extensions ?? []
    this.registry = new Registry(
      ...stdlib,
      ...builtinModules,
      ...extensions.flatMap((e) => e.functions ?? []),
      ...(options.functions ?? []),
    )
    this.rest = new Rest(options.token, options.api)
    this.store = options.store ?? memoryStore()
    this.prefixes = (options.prefixes ?? []).map((p) =>
      p.includes("$") ? compile(p, this.registry, { allowUnsafe: options.allowUnsafe }) : p,
    )
    if (Array.isArray(options.commands)) this.addCommands(...options.commands)
  }

  get ping(): number {
    return this.gateway?.ping ?? -1
  }

  addCommands(...commands: Command[]): this {
    for (const command of commands) {
      try {
        const type = command.type ?? "messageCreate"
        if (!(type in events)) throw new Error(`unknown command type "${type}"`)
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
    const { url } = await this.rest.request<{ url: string }>("GET", "/gateway/bot")
    return new Promise<void>((resolve, reject) => {
      let ready = false
      this.gateway = new Gateway({
        token: this.options.token,
        intents: this.options.intents ?? this.intents(),
        url,
        reconnectDelay: this.options.reconnectDelay,
        onError: (error) => (ready ? this.report(error) : reject(error)),
        onLifecycle: (event, data) =>
          this.runAll(event, { args: [], event: data, extras: event === "debug" ? data : undefined }),
        onDispatch: (event, data) => {
          if (event === "READY") {
            this.user = (data as GatewayReadyDispatchData).user
            this.readyAt = Date.now()
            startSchedules(this)
            ready = true
            syncCommands(this).then(resolve, reject)
          }
          this.dispatch(event, data)
        },
      })
      this.gateway.connect()
    })
  }

  gatewaySend(op: number, d: unknown): void {
    this.gateway?.send(op, d)
  }

  destroy(): void {
    this.gateway?.destroy()
  }

  private intents(): number {
    let bits: number = Intents.Guilds
    for (const c of this.commands) bits |= events[c.type].intents
    return bits
  }

  private report(error: unknown): void {
    if (this.options.onError) this.options.onError(error)
    else console.error(error)
    if (this.commands.some((c) => c.type === "error")) {
      const message = error instanceof Error ? error.message : String(error)
      for (const c of this.commands)
        if (c.type === "error") this.run(c, { args: [], event: { message }, extras: message })
    }
  }

  async fetchUser(id: string): Promise<APIUser> {
    const cached = this.cache.users.get(id)
    if (cached) return cached
    const user = await this.rest.request<APIUser>("GET", `/users/${id}`)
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

  private dispatch(event: string, data: unknown): void {
    for (const listener of this.listeners) listener(event, data, 0)
    const old = this.cache.previous(event, data)
    const { derived, suppress } = this.cache.derive(event, data)
    this.cache.update(event, data)
    for (const [name, payload, before] of derived) this.runAll(name, { args: [], event: payload, old: before })
    if (event === "READY") this.runAll("shardReady", { args: [], event: { shardId: 0 } })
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
      if (Date.now() - snowflakeTime(edited.id) <= this.options.respondOnEdit) this.onMessage(edited, true)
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
    then(this.resolvePrefixes(message), (prefixes) => this.route(message, prefixes.filter(Boolean), edited))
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

  private runAll(type: EventName, data: Omit<DiscordData, "client" | "container">): void {
    for (const c of this.commands) if (c.type === type) this.execute(c, data, type !== "error")
  }

  private run(c: CompiledCommand, data: Omit<DiscordData, "client" | "container">): void {
    this.execute(c, data, false)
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
      if (container.deleteIn !== undefined)
        setTimeout(
          () => this.rest.request("DELETE", `/channels/${channel}/messages/${sent.id}`).catch(() => {}),
          container.deleteIn,
        )
    } catch (e) {
      if (runData.disableConsoleErrors) return
      if (report) this.report(e)
      else console.error(e)
    }
  }
}
