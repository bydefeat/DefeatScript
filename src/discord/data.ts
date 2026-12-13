import type { APIMessage } from "discord-api-types/v10"
import type { Ctx } from "@/core"
import { DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import type { Command } from "@/discord/commands/prefix"
import type { Container } from "@/discord/container"

export interface DiscordData {
  client: DefeatClient
  container: Container
  message?: APIMessage
  command?: Command
  args: string[]
}

export const discord = (ctx: Ctx): DiscordData => ctx.data as unknown as DiscordData

export const currentMessage = (ctx: Ctx, fn: string): APIMessage => {
  const message = discord(ctx).message
  if (!message) throw new DefeatError(`${fn} can only be used where there is a message`)
  return message
}
