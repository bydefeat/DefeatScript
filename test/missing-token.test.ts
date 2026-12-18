import { expect, test } from "bun:test"
import { DefeatClient } from "@/discord"
import { fakeDiscord } from "@/test/fake-discord"

for (const token of [undefined, "", "   "])
  test(`login with token ${JSON.stringify(token)} fails before calling Discord`, async () => {
    const discord = fakeDiscord()
    const client = new DefeatClient({ token: token as string, prefixes: ["!"], commands: [], api: discord.api })
    try {
      await expect(client.login()).rejects.toThrow("No bot token")
      expect(discord.requests).toEqual([])
    } finally {
      client.destroy()
      discord.stop()
    }
  })
