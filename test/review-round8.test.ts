import { describe, expect, setSystemTime, test } from "bun:test"
import { reply, start, waitFor } from "@/test/harness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("round 8: sandbox timers", () => {
  test("timer runs count against the guild's runs quota and resume when it frees", async () => {
    const { discord, client, errors } = await start(
      [
        {
          name: "go",
          code: "$setTimeout[$wait[300ms];10ms]$setTimeout[$wait[300ms];10ms]$setInterval[$sendMessage[200;c ran];20ms;c]started",
        },
      ],
      { sandbox: true, tenantLimits: { runs: 2 } },
    )
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    await waitFor(() => client.cache.raw.guilds.size === 1)
    discord.message("!go")
    await sleep(200)
    expect(discord.posts.some((p) => p.body.content === "c ran")).toBe(false)
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("running 2 times at once")
    await waitFor(() => discord.posts.some((p) => p.body.content === "c ran"))
  })
  test("timer ticks count against the guild's timerTicks quota per minute", async () => {
    const { discord, client, errors } = await start(
      [
        { name: "go", code: "$setInterval[$sendMessage[200;tick];10ms;t]started" },
        { name: "usage", code: "$sandboxUsage[timerTicks]/$sandboxLimit[timerTicks]" },
      ],
      { sandbox: true, tenantLimits: { timerTicks: 3 } },
    )
    discord.dispatch("GUILD_CREATE", {
      id: "400",
      name: "Home",
      roles: [],
      members: [],
      channels: [{ id: "200", name: "general", type: 0, guild_id: "400" }],
    })
    await waitFor(() => client.cache.raw.guilds.size === 1)
    const ticks = () => discord.posts.filter((p) => p.body.content === "tick").length
    try {
      discord.message("!go")
      await sleep(200)
      expect(ticks()).toBe(3)
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("ran 3 timer ticks")
      expect((await reply(discord, "!usage"))?.content).toBe("3/3")
      setSystemTime(new Date(Date.now() + 61_000))
      await waitFor(() => ticks() > 3)
    } finally {
      setSystemTime()
    }
  })
})
