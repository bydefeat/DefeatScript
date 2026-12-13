import { expect, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

test("shards identify with their id and route guild payloads", async () => {
  const { discord, client } = await start([{ name: "s", code: "$shardCount $shardID $guildShardID $shardStatus[1]" }], {
    shards: 2,
  })
  const identifies = discord.received.filter((p) => p.op === 2).map((p) => (p.d as { shard: number[] }).shard)
  expect(identifies.sort()).toEqual([
    [0, 2],
    [1, 2],
  ])
  discord.routes.set("GET /guilds/400", { id: "400", name: "D", roles: [] })
  const shard = client.shardFor("400")
  expect((await reply(discord, "!s"))?.content).toBe(`2 ${shard} ${shard} Ready`)
  const before = discord.received.length
  client.gatewaySend(4, { guild_id: "400", channel_id: null })
  client.gatewaySend(3, { status: "online" })
  await waitFor(() => discord.received.length === before + 3)
  expect(discord.received.slice(before).filter((p) => p.op === 4)).toHaveLength(1)
})
