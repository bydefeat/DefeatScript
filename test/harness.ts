import { afterEach } from "bun:test"
import { type ClientOptions, type Command, DefeatClient } from "@/discord"
import { fakeDiscord } from "@/test/fake-discord"

export { fakeDiscord, waitFor } from "@/test/fake-discord"

let cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup) fn()
  cleanup = []
})

export const start = async (commands: Command[] | string, options: Partial<ClientOptions> = {}) => {
  const discord = fakeDiscord()
  const errors: unknown[] = []
  const client = new DefeatClient({
    token: "test-token",
    prefixes: ["!"],
    commands,
    api: discord.api,
    reconnectDelay: 10,
    onError: (e) => errors.push(e),
    ...options,
  })
  cleanup.push(
    () => client.destroy(),
    () => discord.stop(),
  )
  await client.login()
  return { discord, client, errors }
}

export const reply = async (discord: ReturnType<typeof fakeDiscord>, content: string, count = 1) => {
  const before = discord.posts.length
  discord.message(content)
  const start = performance.now()
  while (discord.posts.length < before + count) {
    if (performance.now() - start > 2000) throw new Error(`no reply to "${content}"`)
    await new Promise((r) => setTimeout(r, 5))
  }
  return discord.posts[before]?.body
}
