import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib } from "@/core"
import { reply, start } from "@/test/harness"

const registry = new Registry(...stdlib)
const exec = (source: string) => run(compile(source, registry))

describe("statements", () => {
  test("$ifx picks the first matching branch", () => {
    const code = (n: number) =>
      `$let[n;${n}]$ifx[$if[$get[n] == 1;one $if[true;nested]]$elseIf[$get[n] == 2;two]$elseIf[$get[n] > 1;many]$else[none]]`
    expect([1, 2, 3, 0].map((n) => exec(code(n)))).toEqual(["one nested", "two", "many", "none"])
    expect(exec("$if[;a;b]$elseIf[true;c]$else[d]")).toBe("bcd")
  })

  test("$switch with $case and default", () => {
    const code = (v: string) => `$switch[${v};$case[default;other]$case[a;A]$case[b;B $switch[x;$case[x;X]]]]`
    expect([exec(code("a")), exec(code("b")), exec(code("z"))]).toEqual(["A", "B X", "other"])
    expect(exec("$default[;fallback] $default[x;fallback]")).toBe("fallback x")
  })

  test("$scope isolates variables unless synced", () => {
    expect(exec("$let[a;1]$scope[$let[a;2]$let[b;3]$get[a]]$get[a]$get[b]")).toBe("21")
    expect(exec("$let[a;1]$scope[$let[a;2];true]$get[a]")).toBe("2")
  })

  test("$loop counts down by default, -1 runs until $break", () => {
    expect(exec("$let[n;0]$loop[-1;$letSum[n;1]$if[$get[n] == 3;$break]x]$get[n] $loop[3;$get[i];i]")).toBe("xx3 321")
  })

  test("$error returns the caught message only inside the catch code", () => {
    expect(exec("$try[$sum[$toUpperCase[a]];[$error]][$error]")).toMatch(/^\[\$sum expects a number.*\]\[\]$/)
  })

  test("$localFunction and $callLocalFunction", () => {
    expect(exec("$localFunction[add;$return[$sum[$get[a];$get[b]]];a;b]$callLocalFunction[add;2;3]")).toBe("5")
    expect(() => exec("$localFunction[f;x;a]$callLocalFunction[f]")).toThrow("needs 1 argument(s)")
  })
})

describe("variables and other", () => {
  test("$letSum family and $env paths", () => {
    expect(exec("$letSum[n;5]$letSub[n;1]$letMulti[n;3]$letDivide[n;2]$get[n]")).toBe("6")
    expect(exec('$let[o;$jsonParse[{"a":{"b":7}}]]$env[o;a;b]|$env[o;x]')).toBe("7|")
  })

  test("progress bars", () => {
    expect(exec("$bar[5;10] $bar[3;10;5;#;-]")).toBe("█████▒▒▒▒▒ ##---")
    expect(exec("$advancedBar[5;10;4;░;▒;█]")).toBe("██░░")
  })
})

describe("time", () => {
  test("parsing and formatting", () => {
    expect(
      exec(
        "$parseMS[90061000] $parseMS[90061000;2;, ;true] $parseString[1h30m] $parseString[nope] $parseDigital[3723000]",
      ),
    ).toBe("1 day 1 hour 1 minute 1 second 1 day and 1 hour 5400000 0 01:02:03")
    expect(exec("$unparseDigital[1:02:03] $unparseDate[1970-01-01T00:00:01Z] $parseDate[0;ISO]")).toBe(
      "3723000 1000 1970-01-01T00:00:00.000Z",
    )
    expect(exec("$discordTimestamp[5000;RelativeTime]")).toBe("<t:5:R>")
  })

  test("current date parts honor $setTimezone", () => {
    expect(String(exec("$setTimezone[UTC]$hour[TwoDigit]"))).toBe(String(new Date().getUTCHours()).padStart(2, "0"))
  })

  test("$setTimeout runs later and can be cleared", async () => {
    const r = exec("$setTimeout[$log[never];10s;t]$clearTimeout[t] $clearTimeout[t]")
    expect(r).toBe("true false")
  })
})

describe("crypto and buffer", () => {
  test("hashes and encodings", async () => {
    expect(await exec("$md5[abc] $sha256[abc;base64]")).toBe(
      "900150983cd24fb0d6963f7d28e17f72 ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",
    )
    expect(exec("$createQueryParams[a;1;b;x y] $encodeURI[a b] $randomBytes[4]")).toMatch(
      /^a=1&b=x\+y a%20b [0-9a-f]{8}$/,
    )
  })

  test("round trips", async () => {
    expect(await exec("$decrypt[$encrypt[secret;k];k] $inflate[$deflate[hello hello]]")).toBe("secret hello hello")
    expect(exec("$try[$decrypt[$encrypt[secret;k];wrong];bad]")).resolves.toBe("bad")
  })

  test("buffers use Uint8Array", () => {
    expect(
      exec(
        "$bufferAlloc[b;8]$bufferWriteInt32[b;0;-5]$bufferWriteUtf8[b;4;hi]$bufferReadInt32[b;0] $bufferReadUtf8[b;4;6] $bufferResize[b;6]$bufferLength[b] $bufferToString[b;hex]",
      ),
    ).toBe("-5 hi 6 fbffffff6869")
  })
})

describe("limiter", () => {
  test("$onlyForUsers, $onlyForGuilds and $onlyIf", async () => {
    const { discord } = await start([
      { name: "u", code: "$onlyForUsers[nope;1;300]ok" },
      { name: "x", code: "$onlyForUsers[nope;1]ok" },
      { name: "g", code: "$onlyForGuilds[;1]ok" },
      { name: "i", code: "$onlyIf[1 == 2;no]ok" },
      { name: "c", code: "$callFunction[toUpperCase;hi]" },
    ])
    expect((await reply(discord, "!u"))?.content).toBe("ok")
    expect((await reply(discord, "!x"))?.content).toBe("nope")
    expect((await reply(discord, "!i"))?.content).toBe("no")
    expect((await reply(discord, "!c"))?.content).toBe("HI")
    discord.message("!g")
    expect((await reply(discord, "!u"))?.content).toBe("ok")
  })

  test("$onlyForRoles reads the message member", async () => {
    const { discord } = await start([{ name: "r", code: "$onlyForRoles[denied;9]ok" }])
    discord.routes.set("GET /guilds/400/members/300", { roles: ["8"], user: { id: "300" } })
    expect((await reply(discord, "!r"))?.content).toBe("denied")
  })
})
