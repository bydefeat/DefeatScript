import type { DefeatClient } from "@/discord/client"
import { VoiceConnection } from "@/discord/voice/connection"

export { DAVE_REQUIRED, VoiceConnection } from "@/discord/voice/connection"

const registry = new WeakMap<DefeatClient, Map<string, VoiceConnection>>()

const connections = (client: DefeatClient): Map<string, VoiceConnection> => {
  let map = registry.get(client)
  if (map) return map
  const created = new Map<string, VoiceConnection>()
  map = created
  registry.set(client, created)
  client.listeners.add((event, data) => {
    const d = data as { guild_id?: string; user_id?: string }
    const connection = d.guild_id ? created.get(d.guild_id) : undefined
    if (!connection) return
    if (event === "VOICE_STATE_UPDATE" && d.user_id === client.user?.id)
      connection.onVoiceState(data as Parameters<VoiceConnection["onVoiceState"]>[0])
    else if (event === "VOICE_SERVER_UPDATE")
      connection.onVoiceServer(data as Parameters<VoiceConnection["onVoiceServer"]>[0])
  })
  return map
}

export const getVoice = (client: DefeatClient, guild: string): VoiceConnection | undefined =>
  registry.get(client)?.get(guild)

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
  else client.gatewaySend(4, { guild_id: guild, channel_id: null, self_mute: false, self_deaf: false })
  return connection !== undefined
}
