import type { APIMessage, APIUser, GatewayReadyDispatchData } from "discord-api-types/v10"
import { compile, type FunctionDef, type Module, Registry, run, stdlib } from "@/core"
import { loadCommands } from "@/discord/commands/loader"
import { type Command, type CompiledCommand, matchPrefix, splitCommand } from "@/discord/commands/prefix"
import { Container } from "@/discord/container"
import type { DiscordData } from "@/discord/data"
import { type EventName, events, Intents } from "@/discord/events"
import { Gateway } from "@/discord/gateway"
import { builtinModules } from "@/discord/modules"
import { Rest } from "@/discord/rest"
import { memoryStore, type Store } from "@/store"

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
  onError?: (error: unknown) => void
}

export class DefeatClient {
  readonly registry: Registry
  readonly rest: Rest
  readonly store: Store
  readonly commands: CompiledCommand[] = []
  user?: APIUser
  private readonly options: ClientOptions
  private gateway?: Gateway

  constructor(options: ClientOptions) {
    this.options = options
    this.registry = new Registry(...stdlib, ...builtinModules, ...(options.functions ?? []))
    this.rest = new Rest(options.token, options.api)
    this.store = options.store ?? memoryStore()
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
        onDispatch: (event, data) => {
          if (event === "READY") {
            this.user = (data as GatewayReadyDispatchData).user
            ready = true
            resolve()
          }
          this.dispatch(event, data)
        },
      })
      this.gateway.connect()
    })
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
  }

  private dispatch(event: string, data: unknown): void {
    if (event === "READY") this.runAll("ready", { args: [] })
    else if (event === "MESSAGE_CREATE") this.onMessage(data as APIMessage)
  }

  private onMessage(message: APIMessage): void {
    if (message.author.id === this.user?.id) return
    const fromBot = message.author.bot === true
    const prefix = matchPrefix(message.content, this.options.prefixes ?? [])
    const { name, args } = prefix === undefined ? { name: "", args: [] } : splitCommand(message.content, prefix)
    for (const c of this.commands) {
      if (c.type !== "messageCreate") continue
      if (fromBot && !(c.command.allowBots ?? this.options.allowBots)) continue
      if (c.names.length === 0) this.execute(c, { message, args: message.content.split(/\s+/).filter(Boolean) })
      else if (prefix !== undefined && c.names.includes(name)) this.execute(c, { message, args })
    }
  }

  private runAll(type: EventName, data: Pick<DiscordData, "args" | "message">): void {
    for (const c of this.commands) if (c.type === type) this.execute(c, data)
  }

  private async execute(c: CompiledCommand, data: Pick<DiscordData, "args" | "message">): Promise<void> {
    const container = new Container()
    try {
      const output = await run(c.program, {
        data: { ...data, command: c.command, client: this, container } satisfies DiscordData,
      })
      if (output === null || !data.message) return
      container.content = output
      const payload = container.payload(data.message.id)
      if (payload) await this.rest.request("POST", `/channels/${data.message.channel_id}/messages`, payload)
    } catch (e) {
      this.report(e)
    }
  }
}
