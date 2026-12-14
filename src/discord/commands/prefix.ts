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
  // the longest prefix wins, so "!!" is not read as "!" followed by "!", and the match is cut from the
  // original text by the prefix's own length (lowercasing can change a string's length, e.g. "İ")
  let found: string | undefined
  for (const p of prefixes) {
    if (found !== undefined && p.length <= found.length) continue
    const head = content.slice(0, p.length)
    if (insensitive ? head.toLowerCase() === p.toLowerCase() : head === p) found = head
  }
  return found
}

export const splitCommand = (content: string, prefix: string): { name: string; args: string[] } => {
  const [name = "", ...args] = content.slice(prefix.length).trim().split(/\s+/)
  return { name: name.toLowerCase(), args: args.filter(Boolean) }
}
