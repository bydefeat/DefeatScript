import { describe, expect, test } from "bun:test"
import { Ctx, callLimits, compile, Registry, Resources, run, Scope, stdlib } from "@/core"
import { checkRequest } from "@/discord/sandbox"
import { sqliteStore } from "@/store"
import { start, waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (source: string, options = {}) => run(compile(source, registry), options)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("round 3: deep recursion", () => {
  test("a deep recursion ends with the frame limit, not a stack overflow", () => {
    let body = "$if[$get[n]>0;$call[f;$sum[$get[n];-1]];done]"
    for (let i = 0; i < 20; i++) body = `$if[true;${body}]`
    expect(() => exec(`$fn[f;${body};n]$call[f;3000]`, { maxDepth: 1e9, maxSteps: 1e9 })).toThrow(
      `nested more than ${callLimits.frames} deep`,
    )
    expect(exec(`$fn[f;${body};n]$call[f;10]`)).toBe("done")
  })

  test("an error inside a local function does not leave the caller in its scope", () => {
    expect(exec("$let[x;outer]$fn[f;$let[x2;in]$sum[$get[v];$get[nope]];v]$try[$call[f;1]]$get[x]-$get[v]")).toBe(
      "outer-",
    )
  })
})

describe("round 3: suspected issues", () => {
  test("$wait in a run that is already over fails at once", async () => {
    // the run's signal can end while an argument is still being worked out, after the call's own step
    const ctx = new Ctx(new Scope(), { maxSteps: 100, maxDepth: 10, signal: AbortSignal.abort() })
    const wait = registry.get("$wait")?.run as (ctx: Ctx, d: string) => Promise<string>
    const started = performance.now()
    await expect(wait(ctx, "10s")).rejects.toThrow("Run aborted")
    expect(performance.now() - started).toBeLessThan(500)
  })

  test("the sqlite store keeps NaN and Infinity as their text, not null", async () => {
    const s = await sqliteStore(":memory:")
    s.set("a", Number.NaN)
    s.set("b", [Number.POSITIVE_INFINITY, 1])
    expect(s.get("a")).toBe("NaN")
    expect(s.get("b")).toEqual(["Infinity", 1])
    s.close()
  })

  test("a GET with a body is refused with a reason", async () => {
    await expect(
      exec("$httpSetBody[x]$httpRequest[https://example.invalid/;get]", { net: { allowPrivate: true } }),
    ).rejects.toThrow("cannot have a body")
  })

  test("$pathResolve is unsafe: it reveals the bot's working directory", () => {
    expect(() => compile("$pathResolve[a]", registry)).toThrow("unsafe")
    expect(compile("$pathResolve[/a;b]", registry, { allowUnsafe: true })).toBeDefined()
  })

  test("timers are capped per owner, a named timer replacing its namesake is not", () => {
    const before = Resources.limits.timers
    Resources.limits.timers = 3
    const resources = new Resources()
    try {
      exec("$setTimeout[x;1h;a]$setTimeout[x;1h;b]$setTimeout[x;1h;c]$setTimeout[x;1h;c]", { resources })
      expect(() => exec("$setTimeout[x;1h]", { resources })).toThrow("Too many timers")
    } finally {
      resources.clearAll()
      Resources.limits.timers = before
    }
  })

  test("sockets are capped per owner", async () => {
    const before = Resources.limits.sockets
    Resources.limits.sockets = 0
    try {
      await expect(exec("$ws[wss://example.invalid/]")).rejects.toThrow("too many sockets")
    } finally {
      Resources.limits.sockets = before
    }
  })

  test("a channel given as a number in a body is checked like its digits", async () => {
    const client = {
      cache: { raw: { channels: new Map([["201", { id: "201", guild_id: "401" }]]), guilds: new Map() } },
      rest: { request: async () => ({ id: "201", guild_id: "401" }) },
    }
    await expect(
      checkRequest(client as never, { guild: "400" }, "POST", "/channels/200/messages", {
        message_reference: { channel_id: 201 },
      }),
    ).rejects.toThrow()
  })
})

describe("round 3: modals after a defer", () => {
  const interact = (discord: Awaited<ReturnType<typeof start>>["discord"], data: Record<string, unknown>) => {
    discord.routes.set("POST /interactions/9/tok/callback", null)
    discord.routes.set("PATCH /webhooks/1/tok/messages/@original", { id: "5" })
    discord.dispatch("INTERACTION_CREATE", {
      id: "9",
      application_id: "1",
      token: "tok",
      type: 3,
      guild_id: "400",
      channel_id: "200",
      member: { user: { id: "300", username: "vani" } },
      data,
    })
  }

  test("a modal after $defer is not sent, and the reply still is", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "open", code: "$defer$modal[form;Title]$addTextInput[n;Name]still here" },
    ])
    interact(discord, { custom_id: "open", component_type: 2 })
    await waitFor(() => discord.requests.some((r) => r.method === "PATCH"))
    const sent = discord.requests.filter((r) => r.path.includes("/interactions/") || r.path.includes("/webhooks/"))
    expect(sent.map((r) => (r.body as { type?: number })?.type)).not.toContain(9)
    expect(sent.find((r) => r.method === "PATCH")?.body).toMatchObject({ content: "still here" })
  })

  test("$showModal after $defer is refused and recorded", async () => {
    const { discord } = await start([
      {
        type: "interactionCreate",
        name: "open",
        code: "$defer$modal[form;Title]$showModal$interactionFollowUp[$lastError]",
      },
    ])
    discord.routes.set("POST /webhooks/1/tok", { id: "6" })
    interact(discord, { custom_id: "open", component_type: 2 })
    await waitFor(() => discord.requests.some((r) => r.path === "/webhooks/1/tok"))
    const types = discord.requests.map((r) => (r.body as { type?: number })?.type)
    expect(types).not.toContain(9)
    expect(discord.requests.find((r) => r.path === "/webhooks/1/tok")?.body).toMatchObject({
      content: expect.stringContaining("already answered or deferred"),
    })
  })
})

void sleep
