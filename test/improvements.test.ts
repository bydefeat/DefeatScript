import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib, type Value } from "@/core"
import { nestedQuantifier } from "@/core/stdlib/regex"
import { checkMessage } from "@/discord/limits"
import { memoryStore, type Store } from "@/store"
import { start, waitFor } from "@/test/harness"

const dm = (discord: Awaited<ReturnType<typeof start>>["discord"], content: string, user: string, channel: string) =>
  discord.dispatch("MESSAGE_CREATE", {
    id: `m${user}`,
    channel_id: channel,
    content,
    author: { id: user, username: `u${user}` },
  })

/** A store whose every call resolves later, like a network database. */
const slowStore = (): Store => {
  const inner = memoryStore()
  const later = <T>(fn: () => T) => new Promise<T>((r) => setTimeout(() => r(fn()), 5))
  return {
    get: (k) => later(() => inner.get(k) as Value | undefined),
    set: (k, v, ttl) => later(() => inner.set(k, v, ttl) as void),
    delete: (k) => later(() => inner.delete(k) as boolean),
    list: (p) => later(() => inner.list(p) as [string, Value][]),
  }
}

describe("guild variables in DMs", () => {
  test("each DM channel has its own guild variables", async () => {
    const { discord } = await start([
      { name: "set", code: "$setGuildVar[n;$message]$c[x]ok" },
      { name: "get", code: "[$getGuildVar[n;;none]]" },
    ])
    dm(discord, "!set one", "501", "801")
    await waitFor(() => discord.posts.length === 1)
    dm(discord, "!get", "502", "802")
    await waitFor(() => discord.posts.length === 2)
    dm(discord, "!get", "501", "801")
    await waitFor(() => discord.posts.length === 3)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["ok", "[none]", "[one]"])
  })
})

describe("cooldowns", () => {
  test("two runs at once on an async store: only one gets through", async () => {
    const { discord } = await start([{ name: "go", code: "$userCooldown[$authorID;1m;wait]went" }], {
      store: slowStore(),
    })
    for (let i = 0; i < 5; i++) discord.message("!go")
    await waitFor(() => discord.posts.length === 5)
    const contents = discord.posts.map((p) => p.body.content).sort()
    expect(contents).toEqual(["wait", "wait", "wait", "wait", "went"])
  })

  test("keys of different commands, types and IDs never collide", async () => {
    const { discord } = await start([
      { name: "a", code: "$cooldown[a_user_1_2;1m;busy]$userCooldown[1_2;1m;busy]$memberCooldown[1;2;1m;busy]free" },
      { name: "a_user", code: "$userCooldown[1;1m;busy]free" },
    ])
    discord.message("!a")
    await waitFor(() => discord.posts.length === 1)
    discord.message("!a_user")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts.map((p) => p.body.content)).toEqual(["free", "free"])
  })
})

describe("$useChannel", () => {
  test("moves the output but not the channel the event happened in", async () => {
    const { discord } = await start([{ name: "log", code: "$useChannel[777]from $channelID" }])
    discord.message("!log")
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]).toMatchObject({ channel: "777", body: { content: "from 200" } })
  })

  test("$send follows $useChannel", async () => {
    const { discord } = await start([{ name: "s", code: "$useChannel[778]$send[hi]" }])
    discord.message("!s")
    await waitFor(() => discord.posts.length >= 1)
    expect(discord.posts[0]).toMatchObject({ channel: "778", body: { content: "hi" } })
  })
})

describe("$lastError", () => {
  test("says why a function answered false, and only in the run it failed in", async () => {
    const { discord } = await start([
      { name: "ban", code: "$ban[400;999]|$lastError|$lastError[status]|$clearLastError$lastError" },
      { name: "fine", code: "[$lastError]" },
    ])
    discord.message("!ban")
    await waitFor(() => discord.posts.length === 1)
    discord.message("!fine")
    await waitFor(() => discord.posts.length === 2)
    expect(discord.posts[0]?.body.content).toBe("false|Discord API 404: Unknown route|404|")
    expect(discord.posts[1]?.body.content).toBe("[]")
  })
})

describe("message limits", () => {
  test("a message that breaks a limit fails with a clear error and sends nothing", async () => {
    expect(() => checkMessage({ content: "x".repeat(2001) })).toThrow(
      "the message content is 2001 long, the limit is 2000",
    )
    expect(() => checkMessage({ embeds: [{ title: "t".repeat(257) }] })).toThrow("embed 1 title")
    expect(() =>
      checkMessage({ embeds: [{ fields: Array.from({ length: 26 }, () => ({ name: "a", value: "b" })) }] }),
    ).toThrow("embed 1 field list is 26 long")
    expect(() =>
      checkMessage({ embeds: Array.from({ length: 2 }, () => ({ description: "d".repeat(3001) })) }),
    ).toThrow("the text of all embeds together")
    expect(() =>
      checkMessage({
        components: [{ type: 1, components: Array.from({ length: 6 }, () => ({ type: 2, label: "a" })) }],
      }),
    ).toThrow("action row 1 is 6 long")
    expect(() =>
      checkMessage({ components: [{ type: 1, components: [{ type: 2, custom_id: "c".repeat(101) }] }] }),
    ).toThrow("component 1.1 custom ID")
    // components v2 count every component, not rows
    const v2 = Array.from({ length: 8 }, () => ({ type: 10, content: "x" }))
    expect(() => checkMessage({ components: v2, flags: 32768 })).not.toThrow()
    expect(() => checkMessage({ components: [...v2, ...v2, ...v2, ...v2, ...v2, v2[0]], flags: 32768 })).toThrow(
      "component count is 41",
    )
    // emoji count as one character each, as Discord counts them
    expect(() => checkMessage({ content: "😀".repeat(2000) })).not.toThrow()
  })

  test("a script whose reply is too long reports the limit", async () => {
    const { discord, errors } = await start([{ name: "long", code: "$repeat[a;2500]" }])
    discord.message("!long")
    await waitFor(() => errors.length === 1)
    expect(String(errors[0])).toContain("limit is 2000")
    expect(discord.posts).toHaveLength(0)
  })
})

describe("regex safety", () => {
  test("the fallback shape check finds nested unbounded quantifiers, not ordinary patterns", async () => {
    const n = nestedQuantifier
    for (const bad of [
      "(a+)+",
      "(a*)*",
      "(\\w+\\s?)*$",
      "((ab)*)+",
      "(?:x+)+y",
      "(a|b+)*",
      "(.*a){20,}",
      "(?<n>a+)+",
      "((a+))+",
    ])
      expect([bad, n(bad)]).toEqual([bad, true])
    for (const fine of [
      "a+b+",
      "(ab)+",
      "[a+]+",
      "(a+)?",
      "\\(a+\\)+",
      "(a+){2}",
      "\\d{3}-\\d+",
      "(?:foo|bar)+",
      "a*?b",
      "(a+)b+",
      "(?=a+)x",
      "(a{1,3})+",
    ])
      expect([fine, n(fine)]).toEqual([fine, false])
  })

  test("$replaceRegex stops a pattern that backtracks too long instead of freezing", async () => {
    const registry = new Registry(...stdlib)
    const go = (code: string) => run(compile(code, registry))
    expect(await go("$replaceRegex[a1b22;[0-9]+;g;#]")).toBe("a#b#")
    expect(await go("$replaceRegex[aaa bbb aaa;a+;g;x;1]")).toBe("x bbb aaa")
    expect(await go("$replaceRegex[2024-01-02 and 2025-03-04;([0-9]+)-([0-9]+)-([0-9]+);g;$3/$2/$1]")).toBe(
      "02/01/2024 and 04/03/2025",
    )
    // the heuristic missed these: they are stopped by the time limit now, whatever their shape
    for (const pattern of ["(a+)+b", "(a|a)*b", "(a|aa)+b", "(a+){10}b", `${"[a-z]*".repeat(9)}x`]) {
      const started = performance.now()
      await expect(Promise.resolve().then(() => go(`$replaceRegex[${"a".repeat(40)}!;${pattern};;x]`))).rejects.toThrow(
        "backtracks too much",
      )
      expect(performance.now() - started).toBeLessThan(1500)
    }
    // the worker that was stopped is replaced: later patterns still run
    expect(await go(`$replaceRegex[${"a".repeat(40)}b;a+b;;x]`)).toBe("x")
    await expect(Promise.resolve().then(() => go("$replaceRegex[x;(;;y]"))).rejects.toThrow("Invalid regex")
  })
})

describe("nesting limit", () => {
  const registry = new Registry(...stdlib)
  const nested = (n: number) => `${"$toUpperCase[".repeat(n)}x${"]".repeat(n)}`

  test("deep but reasonable scripts compile and run", async () => {
    expect(await run(compile(nested(150), registry))).toBe("X")
    expect(await run(compile(`$if[${"(".repeat(150)}1==1${")".repeat(150)};yes;no]`, registry))).toBe("yes")
  })

  test("absurdly deep scripts are refused with a clear error, not a stack overflow", () => {
    expect(() => compile(nested(5000), registry)).toThrow("nested more than 200 levels deep")
    expect(() => compile(`$if[${"(".repeat(5000)}1${")".repeat(5000)};a;b]`, registry)).toThrow(
      "Parentheses are nested more than 200 levels deep",
    )
    expect(() => compile(`$if[${"!".repeat(5000)}1;a;b]`, registry)).toThrow("nested more than 200")
  })
})

describe("registry", () => {
  test("replace with a repeated name: the last wins and nothing is left removed", () => {
    const registry = new Registry(...stdlib)
    const first = { name: "$toUpperCase", args: [], run: () => "first" }
    const second = { name: "$toUpperCase", args: [], run: () => "second" }
    const extra = { name: "$extra", args: [], run: () => "x" }
    registry.replace(first as never, { name: "ext", functions: [second, extra] } as never)
    expect(registry.get("$toUpperCase")).toBe(second as never)
    expect(registry.moduleOf("$toUpperCase")).toBe("ext")
    expect(registry.get("$extra")).toBe(extra as never)
    expect(registry.get("$toLowerCase")).toBeDefined()
  })
})
