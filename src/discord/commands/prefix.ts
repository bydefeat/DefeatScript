import type { Program } from "@/core"
import type { EventName } from "@/discord/events"

export interface Command {
  name?: string
  aliases?: string[]
  type?: EventName | (string & {})
  code: string
  allowBots?: boolean
  guildOnly?: boolean
  respondOnEdit?: boolean
  path?: string
}

export interface CompiledCommand {
  command: Command
  type: string
  names: string[]
  program: Program
}

export const matchPrefix = (content: string, prefixes: readonly string[], insensitive = false): string | undefined => {
  const text = insensitive ? content.toLowerCase() : content
  const found = prefixes.find((p) => text.startsWith(insensitive ? p.toLowerCase() : p))
  return found === undefined ? undefined : content.slice(0, found.length)
}

export const splitCommand = (content: string, prefix: string): { name: string; args: string[] } => {
  const [name = "", ...args] = content.slice(prefix.length).trim().split(/\s+/)
  return { name: name.toLowerCase(), args: args.filter(Boolean) }
}
