import { DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { VoiceConnection } from "@/discord/voice/connection"

export { DAVE_REQUIRED, VoiceConnection } from "@/discord/voice/connection"

const registry = new WeakMap<DefeatClient, Map<string, VoiceConnection>>()

const connections = (client: DefeatClient): Map<string, VoiceConnection> => {
  const existing = registry.get(client)
  if (existing) return existing
  const map = new Map<string, VoiceConnection>()
  registry.set(client, map)
  client.listeners.add((event, data) => {
    const d = data as { guild_id?: string; user_id?: string }
    const connection = d.guild_id ? map.get(d.guild_id) : undefined
    if (!connection) return
    if (event === "VOICE_STATE_UPDATE" && d.user_id === client.user?.id)
      connection.onVoiceState(data as Parameters<VoiceConnection["onVoiceState"]>[0])
    else if (event === "VOICE_SERVER_UPDATE")
      connection.onVoiceServer(data as Parameters<VoiceConnection["onVoiceServer"]>[0])
  })
  return map
}

export const destroyVoice = (client: DefeatClient): void => {
  for (const connection of [...(registry.get(client)?.values() ?? [])]) connection.destroy()
}

export const getVoice = (client: DefeatClient, guild: string): VoiceConnection | undefined =>
  registry.get(client)?.get(guild)

const unclaimed = (client: DefeatClient, guild: string): void => {
  for (const guard of client.voiceGuards) {
    const owner = guard(guild)
    if (owner)
      throw new DefeatError(`the bot is in a voice channel in this server through ${owner}, leave it there first`)
  }
}

export const joinVoice = async (
  client: DefeatClient,
  guild: string,
  channel: string,
  selfMute = false,
  selfDeaf = false,
): Promise<VoiceConnection> => {
  const map = connections(client)
  let connection = map.get(guild)
  if (!connection) {
    unclaimed(client, guild)
    const created = new VoiceConnection(client, guild)
    created.onDestroy = () => {
      if (map.get(guild) === created) map.delete(guild)
    }
    map.set(guild, created)
    connection = created
  }
  await connection.join(channel, selfMute, selfDeaf)
  return connection
}

export const leaveVoice = (client: DefeatClient, guild: string): boolean => {
  const connection = getVoice(client, guild)
  if (connection) connection.destroy()
  else {
    unclaimed(client, guild)
    client.gatewaySend(4, { guild_id: guild, channel_id: null, self_mute: false, self_deaf: false })
  }
  return connection !== undefined
}
