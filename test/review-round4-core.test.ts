import { afterEach, describe, expect, spyOn, test } from "bun:test"
import {
  arg,
  Ctx,
  compile,
  defineFunction,
  defineModule,
  looseEquals,
  Registry,
  Resources,
  regexLimits,
  run,
  Scope,
  stdlib,
  stringify,
} from "@/core"
import { toJSON, type Value } from "@/core/runtime/value"
import { bufferLimits } from "@/core/stdlib/buffer"
import { regexReplace } from "@/core/stdlib/regex"
import { sqliteStore } from "@/store"

const registry = new Registry(...stdlib)
const exec = (source: string, options = {}) => run(compile(source, registry), options)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (check: () => boolean, ms = 2000) => {
  const started = performance.now()
  while (!check()) {
    if (performance.now() - started > ms) throw new Error("timed out waiting for condition")
    await sleep(5)
  }
}
const timed = <T>(fn: () => T): [T | Error, number] => {
  const started = performance.now()
  try {
    return [fn(), performance.now() - started]
  } catch (e) {
    return [e as Error, performance.now() - started]
  }
}

describe("round 4 core: text of shared values (1)", () => {
  test("an array that holds itself many times over is refused as text, fast", () => {
    const [r, ms] = timed(() =>
      exec("$let[x;a]$loop[25;$let[x;$array[$get[x];$get[x]]]]$charCount[$get[x]]", { timeout: 2000 }),
    )
    expect(r).toBeInstanceOf(Error)
    expect(String(r)).toContain("over the limit")
    expect(ms).toBeLessThan(1500)
    for (const fn of ["$jsonStringify[x]", "$arrayJoin[x]", "$get[x]"]) {
      expect(() => exec(`$let[x;a]$loop[25;$let[x;$array[$get[x];$get[x]]]]${fn}`)).toThrow("limit")
    }
    // one long text held a thousand times
    const big = "$arrayCreate[a;1000]$arrayFill[a;$repeat[x;9000000]]$arrayPushJSON[a;[1]]"
    for (const fn of ["$arrayJoin[a]", "$get[a]", "$arrayJoin[b]"]) {
      const [e, took] = timed(() => exec(`${big}$let[b;$array[$get[a];$get[a]]]${fn}`))
      expect(String(e)).toContain("over the limit")
      expect(took).toBeLessThan(1500)
    }
    const [r2, took2] = timed(() => exec(`${big}$arrayIncludes[a;$array[1]] $arrayUnique[a;b]$arrayLength[b]`))
    expect(r2).toBe("true 2")
    expect(took2).toBeLessThan(1500)
    // many distinct arrays, each a large text, are compared up to the limit only
    const [r3, took3] = timed(() =>
      exec("$let[s;$repeat[x;9000000]]$arrayCreate[c;100]$arrayMap[c;i;$array[$get[s]];c]$arrayUnique[c;d]"),
    )
    expect(String(r3)).toContain("Comparing array items as text over the limit")
    expect(took3).toBeLessThan(1500)
    // a shared value of modest size is still written in full
    expect(exec("$let[x;a]$loop[3;$let[x;$array[$get[x];$get[x]]]]$get[x]")).toBe(
      '[[["a","a"],["a","a"]],[["a","a"],["a","a"]]]',
    )
  })

  test("stringify writes what JSON.stringify writes", () => {
    const shared = { a: [1, "x"], b: null }
    const values: Value[] = [
      [],
      {},
      [1, -0, 1.5e21, 'é\n"', null, true, 10n, [shared, shared]],
      { z: 1, a: { "": [] }, "k\u0000": " ", n: 12345678901234567890n },
      [{ deep: [[[[]]]] }],
    ]
    const json = (v: unknown, space?: number) =>
      JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), space)
    for (const v of values) {
      expect(stringify(v)).toBe(json(v))
      expect(toJSON(v, { space: 2 })).toBe(json(v, 2))
    }
    expect(toJSON([Number.NaN, { x: Number.POSITIVE_INFINITY }])).toBe('[null,{"x":null}]')
    expect(toJSON([Number.NaN], { nonFinite: "text" })).toBe('["NaN"]')
    expect(exec('$jsonLoad[x;{"a":[1,{"b":2}]}]$jsonStringify[x;2]')).toBe(json({ a: [1, { b: 2 }] }, 2))
  })

  test("the store refuses a shared value whose text is too large", async () => {
    let v: Value = "a"
    for (let i = 0; i < 30; i++) v = [v, v]
    const s = await sqliteStore(":memory:")
    const [r, ms] = timed(() => s.set("k", v))
    expect(String(r)).toContain("over the limit")
    expect(ms).toBeLessThan(1500)
    s.set("n", [Number.NaN, 5n])
    expect(s.get("n")).toEqual(["NaN", "5"])
    s.close()
  })
})

describe("round 4 core: arrays in variables (2)", () => {
  test("$textSplit, $arrayLoad and $segmentTextSplit refuse more than MAX_ARRAY parts", () => {
    expect(() => exec("$textSplit[$repeat[a;1500000];]")).toThrow("over 1000000 parts")
    expect(() => exec("$arrayLoad[a;,;$repeat[a,;1000001]]")).toThrow("over 1000000 parts")
    expect(() => exec("$segmentTextSplit[$repeat[a;1000001]]")).toThrow("over 1000000 parts")
    expect(exec("$textSplit[a,b,c;,]$getSplitTextLength")).toBe("3")
  })

  test("$arrayConcat counts before it copies, and pushes cannot grow an array past the cap", () => {
    expect(() => exec("$arrayCreate[a;600000]$arrayConcat[b;a;a]")).toThrow("over the limit")
    expect(() => exec("$arrayCreate[a;600000]$arrayConcat[a;a]$arrayConcat[a;a;a]")).toThrow("over the limit")
    expect(() => exec("$arrayCreate[a;1000000]$arrayPush[a;x]")).toThrow("over the limit")
    expect(exec("$arrayCreate[a;2]$arrayConcat[b;a;a]$arrayLength[b]")).toBe("4")
  })
})

describe("round 4 core: buffers (3)", () => {
  const before = { ...bufferLimits }
  afterEach(() => Object.assign(bufferLimits, before))

  test("one run holds at most bufferLimits.total bytes of buffers, its $async code included", async () => {
    bufferLimits.total = 1000
    expect(() => exec("$bufferAlloc[a;600]$bufferAlloc[b;600]")).toThrow("over the limit of 1000")
    // replacing or shrinking a buffer gives its bytes back
    expect(exec("$bufferAlloc[a;600]$bufferAlloc[a;900]$bufferResize[a;100]$bufferAlloc[b;800]$bufferLength[b]")).toBe(
      "800",
    )
    const errors: unknown[] = []
    await exec("$bufferAlloc[a;600]$async[$bufferAlloc[b;600]]", { onError: (e: unknown) => errors.push(e) })
    await waitFor(() => errors.length > 0)
    expect(String(errors[0])).toContain("over the limit of 1000")
  })
})

describe("round 4 core: pending detached code (4)", () => {
  const before = Resources.limits.pending
  afterEach(() => {
    Resources.limits.pending = before
  })

  test("$async and $wait still waiting are capped per owner", async () => {
    Resources.limits.pending = 5
    const resources = new Resources()
    expect(() => exec("$loop[10;$async[$wait[20ms]]]", { resources })).toThrow("too much code waiting")
    await waitFor(() => resources.pending === 0)
    // once they are done there is room again
    await exec("$loop[2;$async[$wait[1ms]]]$wait[1ms]", { resources })
    await waitFor(() => resources.pending === 0)
  })
})

describe("round 4 core: sockets opened side by side (5)", () => {
  const before = Resources.limits.sockets
  afterEach(() => {
    Resources.limits.sockets = before
  })

  test("a socket's place is taken before its address check waits", async () => {
    using server = Bun.serve({
      port: 0,
      fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no")),
      websocket: { message: () => {} },
    })
    Resources.limits.sockets = 2
    const resources = new Resources()
    const errors: unknown[] = []
    await exec(`$loop[5;$async[$ws[ws://127.0.0.1:${server.port}]]]`, {
      resources,
      net: { allowPrivate: true },
      onError: (e: unknown) => errors.push(e),
    })
    await waitFor(() => errors.length + resources.sockets.size >= 5)
    expect(resources.sockets.size).toBe(2)
    expect(errors.length).toBe(3)
    expect(String(errors[0])).toContain("too many sockets")
    resources.clearAll()
  })
})

describe("round 4 core: regex time (6, 10)", () => {
  const before = regexLimits.timeout
  afterEach(() => {
    regexLimits.timeout = before
  })

  test("a long pattern without quantifiers over long text runs under the time limit", () => {
    regexLimits.timeout = 50
    const text = `${"a".repeat(1998)}\n`.repeat(300)
    const [r, ms] = timed(() => regexReplace(text, ".".repeat(1999), "g", "x"))
    expect(String(r)).toContain("took more than")
    expect(ms).toBeLessThan(1000)
    // short work stays on the main thread and still works
    expect(regexReplace("abc", "b", "g", "x")).toBe("axc")
  })

  test("a worker that was just replaced does not spend the next regex's time starting", () => {
    regexLimits.timeout = 100
    expect(() => regexReplace(`${"a".repeat(30)}b`, "(a+)+$", "", "x")).toThrow("took more than")
    regexLimits.timeout = 5
    expect(regexReplace("aaa", "a+", "g", "b")).toBe("b")
  })
})

describe("round 4 core: big integers and HTTP JSON (7, 8)", () => {
  test("$separateBigint has the big integer digit cap", () => {
    const [r, ms] = timed(() => exec("$separateBigint[$repeat[1;30000]]"))
    expect(String(r)).toContain("too large")
    expect(ms).toBeLessThan(500)
    expect(exec("$separateBigint[1234567890123456789012]")).toBe("1,234,567,890,123,456,789,012")
    expect(() => exec("$separateBigint[abc]")).toThrow("expects an integer")
  })

  test("$httpRequest keeps the exact digits of large integers", async () => {
    using server = Bun.serve({
      port: 0,
      fetch: () =>
        new Response('{"id":1234567890123456789,"s":"12345678901234567890"}', {
          headers: { "content-type": "application/json" },
        }),
    })
    const out = await exec(`$httpRequest[${server.url};GET]$httpResult[id]`, { net: { allowPrivate: true } })
    expect(out).toBe("2001234567890123456789")
  })
})

describe("round 4 core: equality (9)", () => {
  test("a text equals a number only when it spells it in decimal", () => {
    expect(looseEquals("0x10", 16)).toBe(false)
    expect(looseEquals(16, "0b10000")).toBe(false)
    expect(looseEquals("0o20", 16)).toBe(false)
    expect(looseEquals("007", 7)).toBe(true)
    expect(looseEquals(" 1.50 ", 1.5)).toBe(true)
    expect(looseEquals("+5", 5)).toBe(true)
    expect(looseEquals("1e3", 1000)).toBe(true)
    expect(looseEquals(".5", 0.5)).toBe(true)
    expect(looseEquals("", 0)).toBe(false)
    expect(exec("$let[x;0x10]$if[$get[x]==16;T;F]")).toBe("F")
    expect(exec("$let[x;007]$if[$get[x]==7;T;F]")).toBe("T")
  })

  test("$arrayUnique drops what $arrayIncludes calls equal", () => {
    expect(exec("$let[a;$array[1;1.0;01;x;true]]$arrayIncludes[a;1.0] $arrayUnique[a;b]$arrayJoin[b;,]")).toBe(
      "true 1,x,true",
    )
    expect(
      exec('$let[a;$array[a;b;a;2;2]]$arrayPushJSON[a;"2";true;"true";null;""]$arrayUnique[a;b]$arrayJoin[b;|]'),
    ).toBe("a|b|2|true|")
    // texts that spell one number but differ are not equal to each other
    expect(exec("$let[a;$array[1.0;1.00]]$arrayUnique[a;b]$arrayLength[b]")).toBe("2")
  })
})

describe("round 4 core: replacement size (11)", () => {
  test("a replacement is refused before a result past the size cap is built", () => {
    for (const source of [
      "$replaceRegex[$repeat[a;10000];a;g;$repeat[$&;20000]]",
      "$replace[$repeat[a;10000];a;$repeat[b;20000]]",
      "$advancedReplace[$repeat[a;10000];a;$repeat[$&;20000]]",
      "$replaceRegex[$repeat[a;100000];a;g;$']",
      // in the regex worker
      "$replaceRegex[$repeat[ab;10000];a+;g;$repeat[$&;2000]]",
    ]) {
      const [r, ms] = timed(() => exec(source))
      expect(String(r)).toContain("would be over the size limit")
      expect(ms).toBeLessThan(800)
    }
  })

  test("replacement patterns still mean what they mean in JavaScript", () => {
    const cases: [string, RegExp | string, string][] = [
      ["abcabc", /b/g, "[$&|$`|$'|$$|$1|$0]"],
      ["2024-01-05", /(\d+)-(\d+)-(?<day>\d+)/, "$<day>/$2/$1 $<nope> $10 $01 $3x $<day"],
      ["xyz", /(y)/, "$2$11$<a>"],
      ["aaa", "a", "<$&$'>"],
    ]
    for (const [text, pattern, replacement] of cases) {
      const expected =
        typeof pattern === "string" ? text.replaceAll(pattern, replacement) : text.replace(pattern, replacement)
      const source = typeof pattern === "string" ? pattern : pattern.source
      const flags = typeof pattern === "string" ? "g" : pattern.flags
      expect(regexReplace(text, source, flags, replacement)).toBe(expected)
    }
    // with an amount the replacement is literal, as before
    expect(exec("$replaceRegex[aaa;a;g;$&!;2]")).toBe("$&!$&!a")
    expect(exec("$replace[aaa;a;$&;2]")).toBe("$&$&a")
    expect(exec("$advancedReplace[abc;b;[$&]]")).toBe("a[b]c")
  })
})

describe("round 4 core: socket listeners and interval ticks (12)", () => {
  const before = Resources.limits.listeners
  afterEach(() => {
    Resources.limits.listeners = before
  })

  test("a socket takes at most Resources.limits.listeners $wsOn listeners", () => {
    Resources.limits.listeners = 3
    const resources = new Resources()
    const ws = Object.assign(new EventTarget(), { close: () => {} }) as unknown as WebSocket
    const id = resources.addSocket(ws)
    expect(() => exec(`$loop[5;$wsOn[${id};message;x;m]]`, { resources })).toThrow("at most 3 listeners")
  })

  test("an interval skips a tick while the previous one still runs", async () => {
    const scope = new Scope()
    const resources = new Resources()
    await exec("$let[n;0]$setInterval[$let[n;$sum[$get[n];1]]$wait[150ms];10ms;tick]", { scope, resources })
    await sleep(120)
    resources.clearAll()
    expect(scope.get("n")).toBe(1)
  })
})

describe("round 4 core: forks keep the call depth (13)", () => {
  test("code a fork runs right away cannot recurse past maxDepth", () => {
    const sync = defineModule({
      name: "sync",
      functions: [
        defineFunction({ name: "$sync", args: [arg.lazy()], run: (ctx, code) => code(ctx.fork({ scope: ctx.scope })) }),
      ],
    })
    const reg = new Registry(...stdlib, sync)
    expect(() => run(compile("$fn[f;$sync[$call[f]]]$call[f]", reg))).toThrow("Call depth limit")
    const ctx = new Ctx(new Scope(), { maxSteps: 10, maxDepth: 10 })
    ctx.depth = 4
    ctx.frames = 7
    expect(ctx.fork().depth).toBe(4)
    expect(ctx.fork().frames).toBe(7)
    expect(ctx.fork({ detached: true }).depth).toBe(0)
  })
})

describe("round 4 core: console output (14)", () => {
  test("$log, $chalkLog and $logger cut long text and drop escape sequences", () => {
    const lines: string[] = []
    const log = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")))
    const info = spyOn(console, "info").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")))
    try {
      const scope = new Scope()
      scope.set("t", "a\u001b[2J\u001b[31mb\u001b]0;title\u0007c\rd\u009b1Ae\n\tf")
      exec("$log[$repeat[a;100000]]$log[$get[t];x]$chalkLog[$get[t];red]", { scope })
      exec("$logger[Info;$get[t]]", { scope })
      expect(lines[0]?.length).toBeLessThan(4100)
      expect(lines[0]).toContain("truncated")
      expect(lines[1]).toBe("abcde\n\tf x")
      expect(lines[2]).toBe("\u001b[31mabcde\n\tf\u001b[39m")
      expect(lines[3]).toEndWith("[INFO] abcde\n\tf")
    } finally {
      log.mockRestore()
      info.mockRestore()
    }
  })
})

describe("round 4 core: big integers in JSON (15)", () => {
  test("only valid JSON numbers are quoted", () => {
    expect(() => exec('$jsonParse[{"k":-0012345678901234567890}]')).toThrow("Invalid JSON")
    expect(exec('$jsonGet[{"k":-12345678901234567890};k]')).toBe("-12345678901234567890")
  })
})
