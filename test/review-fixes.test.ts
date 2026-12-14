import { describe, expect, test } from "bun:test"
import { compile, defineFunction, Registry, run, Scope, stdlib, Timers } from "@/core"
import { matchPrefix } from "@/discord/commands/prefix"
import { start, waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (code: string, options: Parameters<typeof run>[1] = {}) => run(compile(code, registry), options)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("review fixes: core", () => {
  test("$async writes to the scope it was started in, not the one the caller moved into", async () => {
    // the main run is inside a $loop body (a child scope) when the async code writes
    expect(await exec("$async[$wait[5ms]$let[leak;1]]$loop[1;$wait[30ms]]$has[leak]")).toBe("true")
    expect(await exec("$async[$wait[5ms]$let[leak;1]]$wait[30ms]$has[leak]")).toBe("true")
  })

  test("$async and timer errors reach onError instead of vanishing", async () => {
    const errors: unknown[] = []
    await exec("$async[$jsonParse[bad]]$setTimeout[$jsonParse[bad];1ms]", { onError: (e) => errors.push(e) })
    await waitFor(() => errors.length === 2)
  })

  test("$while keeps its condition on the caller's context", async () => {
    expect(await exec("$let[i;0]$while[$get[i] < 3;$letSum[i;1]$get[i]]")).toBe("123")
  })

  test("quoted operands may contain $calls and escaped quotes", async () => {
    expect(await exec('$let[n;bob]$if["$get[n]" == "bob";yes;no]')).toBe("yes")
    expect(await exec('$let[n;a b]$if["$get[n]!" == "a b!";yes;no]')).toBe("yes")
    expect(await exec('$if["a\\"b" == "a\\"b";yes;no]')).toBe("yes")
    expect(await exec('$if["" == "";yes;no]')).toBe("yes")
    expect(await exec('$if["5" == 5;yes;no]')).toBe("yes")
  })

  test("timers belong to the registry they were started in and clearAll stops them", async () => {
    const a = new Timers()
    const b = new Timers()
    const scope = new Scope()
    await exec("$let[n;0]$setInterval[$letSum[n;1];10ms;tick]", { timers: a, scope })
    // another owner using the same name does not touch it
    expect(await exec("$clearInterval[tick]", { timers: b })).toBe("false")
    await waitFor(() => Number(scope.get("n")) >= 2)
    a.clearAll()
    const seen = scope.get("n")
    await sleep(40)
    expect(scope.get("n")).toBe(seen as number)
    expect(a.all.size).toBe(0)
  })
})

describe("review fixes: discord", () => {
  test("prefix matching picks the longest prefix and cuts the original text", () => {
    expect(matchPrefix("!!ping", ["!", "!!"])).toBe("!!")
    expect(matchPrefix("İİ!ping", ["i̇i̇!"], true)).toBeUndefined()
    expect(matchPrefix("HEY ping", ["hey "], true)).toBe("HEY ")
  })

  test("clientReady runs once for all shards", async () => {
    let ran = 0
    const counter = defineFunction({ name: "$count", run: () => void ran++ })
    await start([{ type: "clientReady", code: "$count" }], { functions: [counter], shards: 3 })
    await waitFor(() => ran >= 1)
    await sleep(50)
    expect(ran).toBe(1)
  })

  test("a throwing dispatch listener does not stop commands", async () => {
    const { discord, client } = await start([{ name: "hi", code: "hello" }])
    client.listeners.add(() => {
      throw new Error("broken extension")
    })
    discord.message("!hi")
    await waitFor(() => discord.posts.length === 1)
  })

  test("restrictions apply to interactions too", async () => {
    const { discord } = await start([{ type: "interactionCreate", name: "btn", code: "clicked" }], {
      restrictions: { userIDs: ["999"] },
    })
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.dispatch("INTERACTION_CREATE", {
      id: "9",
      application_id: "1",
      token: "tok",
      type: 3,
      guild_id: "400",
      channel_id: "200",
      member: { user: { id: "300", username: "vani" } },
      data: { custom_id: "btn", component_type: 2 },
    })
    await sleep(50)
    expect(discord.requests.filter((r) => r.path.startsWith("/interactions/"))).toHaveLength(0)
  })

  test("a reload with a broken file keeps every old command", async () => {
    const { client } = await start([{ name: "a", code: "a" }])
    client.replaceFileCommands([{ name: "x", code: "x", path: "x.ts" }])
    expect(() => client.replaceFileCommands([{ name: "y", code: "$nope", path: "y.ts" }])).toThrow()
    expect(client.commands.map((c) => c.command.name)).toEqual(["a", "x"])
  })

  test("destroy stops script timers", async () => {
    const { discord, client } = await start([{ name: "t", code: "$setInterval[$log[x];10ms]ok" }])
    discord.message("!t")
    await waitFor(() => client.scriptTimers.all.size === 1)
    client.destroy()
    expect(client.scriptTimers.all.size).toBe(0)
  })
})
