import { type ClientOptions, type Command, DefeatClient } from "@/discord"
import { fakeDiscord, waitFor } from "@/test/fake-discord"
export { waitFor }
export const start = async (commands: Command[], options: Partial<ClientOptions> = {}, guild?: Record<string, unknown>) => {
  const discord = fakeDiscord()
  const errors: unknown[] = []
  const client = new DefeatClient({ token: "t", prefixes: ["!"], commands, api: discord.api, reconnectDelay: 10, onError: (e) => errors.push(e), ...options })
  await client.login()
  if (guild) {
    discord.dispatch("GUILD_CREATE", { id: "400", name: "Server", owner_id: "999", roles: [{ id: "400", name: "@everyone", permissions: "0", position: 0 }], channels: [], members: [], presences: [], emojis: [], stickers: [], ...guild })
    await new Promise((r) => setTimeout(r, 50))
  }
  const say = async (content: string, author: Record<string, unknown> = { id: "300", username: "vani" }) => {
    const before = discord.posts.length
    discord.dispatch("MESSAGE_CREATE", { id: "100", channel_id: "200", guild_id: "400", content, author, member: { roles: [] } })
    await waitFor(() => discord.posts.length > before, 3000).catch(() => {})
    return discord.posts[before]?.body
  }
  const end = () => { client.destroy(); discord.stop() }
  return { discord, client, errors, say, end }
}
