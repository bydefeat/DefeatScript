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

describe("review fixes: stdlib", () => {
  const fails = async (code: string, pattern: RegExp) => {
    let error: unknown
    try {
      await exec(code)
    } catch (e) {
      error = e
    }
    expect(String(error)).toMatch(pattern)
  }

  test("$jsonSet refuses an index past the end of an array", async () => {
    await fails("$let[a;$jsonParse[[1]]]$jsonSet[a;100000000;1]", /past the end/)
    expect(await exec("$let[a;$jsonParse[[1]]]$jsonSet[a;1;2]$get[a]")).toBe("true[1,2]")
  })

  test("one call cannot build a huge string or array", async () => {
    await fails("$repeat[ab;100000000]", /over the limit/)
    await fails("$padStart[a;100000000]", /over the limit/)
    await fails("$randomString[100000000]", /over the limit/)
    await fails("$arrayCreate[a;100000000]", /over the limit/)
    await fails("$bar[1;2;100000000]", /over the limit/)
    expect(await exec("$repeat[ab;3]")).toBe("ababab")
  })

  test("$arrayUnique keeps first occurrences, loosely compared", async () => {
    expect(await exec('$let[a;$jsonParse[[1,"1",2,1,3,"x","x"]]]$arrayUnique[a]')).toBe('[1,2,3,"x"]')
  })

  test("an explicit end of 0 means 0, not the end", async () => {
    expect(await exec("$cropText[hello;0;0]|$cropArgs[a b c;0;0]")).toBe("|")
    expect(await exec("$cropText[hello;1]")).toBe("ello")
  })

  test("$randomNumber with a max of 0", async () => {
    for (let i = 0; i < 20; i++) {
      const n = Number(await exec("$randomNumber[-10;0]"))
      expect(n >= -10 && n < 0).toBe(true)
    }
  })

  test("probing the filesystem is unsafe like reading it", () => {
    expect(() => compile("$fileExists[/etc/passwd]$fileSize[/etc/passwd]", registry)).toThrow(/unsafe/)
    expect(() => compile("$fileExists[/etc/passwd]", registry, { allowUnsafe: true })).not.toThrow()
  })
})

describe("review fixes: discord", () => {
  test("image arguments cannot read local files without allowUnsafe", async () => {
    const { discord } = await start([{ name: "av", code: "$setBotAvatar[file:///etc/hostname]" }])
    discord.message("!av")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("false")
    expect(discord.requests.some((r) => r.path === "/users/@me")).toBe(false)
  })

  test("$callFunction rejects a non numeric number", async () => {
    const { discord, errors } = await start([{ name: "c", code: "$callFunction[round;abc]" }])
    discord.message("!c")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("expects a number")
  })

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
