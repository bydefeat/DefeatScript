import type { Program } from "@/core"
import type { EventName } from "@/discord/events"

export interface Command {
  name?: string
  aliases?: string[]
  type?: EventName
  code: string
  allowBots?: boolean
  path?: string
}

export interface CompiledCommand {
  command: Command
  type: EventName
  names: string[]
  program: Program
}

export const matchPrefix = (content: string, prefixes: readonly string[]): string | undefined =>
  prefixes.find((p) => content.startsWith(p))

export const splitCommand = (content: string, prefix: string): { name: string; args: string[] } => {
  const [name = "", ...args] = content.slice(prefix.length).trim().split(/\s+/)
  return { name: name.toLowerCase(), args: args.filter(Boolean) }
}
