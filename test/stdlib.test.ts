import { describe, expect, test } from "bun:test"
import { compile, DefeatError, Registry, run, stdlib } from "@/core"
import { formatDuration, parseDuration } from "@/core/stdlib/time"

const registry = new Registry(...stdlib)
const exec = (source: string, options = {}) => run(compile(source, registry), options)

describe("control", () => {
  test("$c ignores its content, even unknown functions", () => {
    expect(exec("a$c[$nope[ $sum[x] ]]b")).toBe("ab")
  })

  test("$loop with iteration variable", async () => {
    expect(await exec("$loop[3;$get[i],;i;true]")).toBe("1,2,3,")
    expect(exec("$loop[3;$get[i],;i]")).toBe("3,2,1,")
    expect(exec("$loop[0;x]")).toBe("")
  })

  test("$loop stays synchronous", () => {
    expect(exec("$loop[3;x]")).toBe("xxx")
  })

  test("$continue and $break", () => {
    expect(exec("$loop[5;$if[$get[i] == 2;$continue]$if[$get[i] == 4;$break]$get[i];i;true]")).toBe("13")
  })

  test("$while re-evaluates its condition", () => {
    expect(exec("$let[n;0]$while[$get[n] < 3;$let[n;$sum[$get[n];1]]$get[n]]")).toBe("123")
  })

  test("$return inside a loop leaves the script", () => {
    expect(exec("$loop[5;$if[$get[i] == 2;$return[done]]$get[i];i;true]after")).toBe("done")
  })

  test("$try catches errors and exposes the message", () => {
    expect(exec("$try[$sum[$toUpperCase[bad]];caught: $error;e]")).toStartWith("caught: $sum expects a number")
    expect(exec("$try[fine;caught]")).toBe("fine")
    expect(exec("$try[$sum[$jsonParse[x]]]rest")).toBe("rest")
  })

  test("$try restores scope after an error inside a loop", () => {
    expect(exec("$let[x;1]$try[$loop[2;$let[y;2]$sum[$get[y]x]]]$get[x]$get[y]")).toBe("1")
  })

  test("$try works with async code", async () => {
    expect(await exec("$try[$wait[1]$sum[$toUpperCase[late]];caught $get[e];e]")).toStartWith(
      "caught $sum expects a number",
    )
  })

  test("$fn and $call with params and return values", () => {
    expect(exec("$fn[add;$return[$sum[$get[a];$get[b]]];a;b]$call[add;2;3]")).toBe("5")
    expect(exec("$fn[hi;Hello $get[name]!;name]$call[hi;Vani]")).toBe("Hello Vani!")
  })

  test("$call keeps the value type", () => {
    expect(exec("$fn[two;$return[$sum[1;1]]]$typeof[$call[two]]")).toBe("number")
  })

  test("$call recursion is limited by maxDepth", () => {
    expect(() => exec("$fn[f;$call[f]]$call[f]", { maxDepth: 10 })).toThrow("Call depth limit of 10 exceeded")
  })

  test("$call of an unknown function", () => {
    expect(() => exec("$call[nope]")).toThrow('Function "nope" is not defined')
  })

  test("$async does not wait", async () => {
    const start = performance.now()
    expect(exec("$async[$wait[50]]now")).toBe("now")
    expect(performance.now() - start).toBeLessThan(40)
  })
})

describe("vars", () => {
  test("$let $get $has $delete", () => {
    expect(exec("$let[a;1]$has[a] $has[b] $delete[a] $has[a] $delete[a]")).toBe("true false true false false")
  })

  test("$typeof", () => {
    expect(exec("$typeof[$sum[1]] $typeof[x] $typeof[$array[]] $typeof[undefined] $typeof[$has[a]] $typeof[5n]")).toBe(
      "number string object undefined boolean bigint",
    )
  })
})

describe("string", () => {
  test("case and trim", () => {
    expect(exec("$toUpperCase[abc;d] $toLowerCase[ABC] $toTitleCase[hello wORLD] [$trim[  x  ]]")).toBe(
      "ABC;D abc Hello World [x]",
    )
  })

  test("$charCount counts length or occurrences", () => {
    expect(exec("$charCount[hello] $charCount[hello;l]")).toBe("5 2")
  })

  test("$replace all or n times", () => {
    expect(exec("$replace[a-b-c;-;+]|$replace[a-b-c;-;+;1]")).toBe("a+b+c|a+b-c")
  })

  test("slicing and searching", () => {
    expect(exec("$sliceText[a b c d;1;3] $startsWith[hello;x;he] $endsWith[hello;x] $checkContains[hello;x;ll]")).toBe(
      "b c true false true",
    )
  })

  test("padding, repeat, reverse", () => {
    expect(exec("$padStart[7;3;0] $padEnd[a;3;.] $repeat[ab;2] $reverseText[abc]")).toBe("007 a.. abab cba")
  })

  test("$randomString", () => {
    expect(String(exec("$randomString[12]"))).toMatch(/^[A-Za-z0-9]{12}$/)
    expect(String(exec("$randomString[5;ab]"))).toMatch(/^[ab]{5}$/)
  })
})

describe("math", () => {
  test("arithmetic", () => {
    expect(exec("$sum[1;2;3] $sub[10;3;2] $multi[2;3;4] $divide[9;2] $modulo[7;3] $pow[2;10] $sub[5]")).toBe(
      "6 5 24 4.5 1 1024 5",
    )
  })

  test("rounding and helpers", () => {
    expect(exec("$round[3.14159;2] $round[2.5] $floor[2.9] $ceil[2.1] $trunc[-2.7] $abs[-4] $sqrt[16]")).toBe(
      "3.14 3 2 3 -2 4 4",
    )
    expect(exec("$min[3;1;2] $max[3;1;2] $min[4] $isNumber[12] $isNumber[x]")).toBe("1 3 4 true false")
  })

  test("$randomNumber floors in [min, max)", () => {
    for (let i = 0; i < 50; i++) {
      const n = Number(exec("$randomNumber[1;3]"))
      expect([1, 2]).toContain(n)
    }
  })
})

describe("array", () => {
  test("arrays live in variables", () => {
    expect(exec("$let[a;$array[x;y;z]]$arrayLength[a] $arrayAt[a;-1] $arrayJoin[a;-] $arrayLength[none]")).toBe(
      "3 z x-y-z 0",
    )
  })

  test("push mutates the variable, not shared copies", () => {
    expect(exec("$let[a;$array[1]]$let[b;$get[a]]$arrayPush[a;2;3]$get[a] $get[b]")).toBe('[1,"2","3"] [1]')
  })

  test("search, slice, order", () => {
    expect(exec("$let[a;$array[3;1;2;1]]$arrayIncludes[a;2] $arrayIndexOf[a;1] $arraySlice[a;;1;3]")).toBe(
      "true 1 [1,2]",
    )
    expect(exec("$let[a;$array[10;9;1]]$arraySort[a;;asc] $get[a] $arraySort[a;;desc]")).toBe(
      "[1,9,10] [1,9,10] [10,9,1]",
    )
    expect(exec("$let[a;$array[a;b;a]]$arrayReverse[a] $arrayUnique[a]")).toBe('["a","b","a"] ["a","b"]')
    expect(exec("$let[a;$array[1]]$let[b;$array[2;3]]$arrayConcat[;a;b]")).toBe("[1,2,3]")
  })

  test("$arrayMap and $arrayFilter", () => {
    expect(exec("$let[a;$array[1;2;3]]$arrayMap[a;n;$return[$multi[$get[n];2]]]")).toBe("[2,4,6]")
    expect(exec("$let[a;$array[1;2;3;4]]$arrayFilter[a;n;$modulo[$get[n];2] == 0;b]$get[b]")).toBe("[2,4]")
    expect(exec("$let[a;$array[1;2;3]]$arrayMap[a;n;$if[$get[n] == 2;$break]$get[n]]")).toBe('["1"]')
  })

  test("$arrayRandomValue picks an element", () => {
    expect(["a", "b"]).toContain(String(exec("$let[a;$array[a;b]]$arrayRandomValue[a]")))
  })
})

describe("json", () => {
  test("parse and read with property access or path", () => {
    expect(exec('$let[u;$jsonParse[{"a":{"b":[1,2]}}]]$get[u].a.b $jsonGet[$get[u];a.b.1] $jsonHas[u;x]')).toBe(
      "[1,2] 2 false",
    )
  })

  test("set and delete traverse a variable", () => {
    expect(exec('$jsonLoad[u;{"a":{"b":1}}]$jsonSet[u;a;c;2] $jsonSet[u;x;y;1] $get[u]')).toBe(
      'true false {"a":{"b":1,"c":2}}',
    )
    expect(exec("$jsonLoad[u;[1,2,3]]$jsonDelete[u;0] $get[u] $jsonDelete[u] $has[u]")).toBe("true [2,3] true false")
  })

  test("keys, values, stringify, isJSON", () => {
    expect(
      exec('$jsonLoad[o;{"a":1,"b":"x"}]$jsonKeys[o] $jsonValues[o] $jsonStringify[o] $isJSON[{] $isJSON[[]]'),
    ).toBe('["a","b"] 1, x {"a":1,"b":"x"} false true')
  })

  test("blocks prototype pollution", () => {
    expect(() => exec("$jsonLoad[o;{}]$jsonSet[o;__proto__;isAdmin;true]")).toThrow('Key "__proto__" is not allowed')
    expect(() => exec("$jsonLoad[o;{}]$jsonSet[o;constructor;x]")).toThrow('Key "constructor" is not allowed')
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined()
  })

  test("invalid JSON is a script error", () => {
    expect(() => exec("$jsonParse[{nope]")).toThrow(DefeatError)
  })
})

describe("time", () => {
  test("parseDuration", () => {
    expect(parseDuration("1500")).toBe(1500)
    expect(parseDuration("30s")).toBe(30_000)
    expect(parseDuration("1h 30m")).toBe(5_400_000)
    expect(() => parseDuration("soon")).toThrow("Invalid duration")
    expect(() => parseDuration("5s later")).toThrow("Invalid duration")
  })

  test("formatDuration", () => {
    expect(formatDuration(5_400_000)).toBe("1h 30m")
    expect(formatDuration(1_234)).toBe("1s 234ms")
    expect(formatDuration(0)).toBe("0ms")
  })

  test("$wait is async and abortable", async () => {
    expect(await exec("a$wait[5ms]b")).toBe("ab")
    await expect(exec("$wait[1h]", { signal: AbortSignal.timeout(10) })).rejects.toThrow("Run aborted")
  })

  test("$now and $executionTime", () => {
    expect(Number(exec("$now"))).toBeGreaterThan(1_700_000_000_000)
    expect(Number(exec("$executionTime"))).toBeGreaterThanOrEqual(0)
  })
})

describe("crypto", () => {
  test("hashes", async () => {
    expect(await exec("$sha256[abc]")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(await exec("$sha1[abc]")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d")
  })

  test("base64 and URI round trips with unicode", () => {
    expect(exec("$base64Encode[xin chào]")).toBe("eGluIGNow6Bv")
    expect(exec("$base64Decode[eGluIGNow6Bv]")).toBe("xin chào")
    expect(exec("$encodeURIComponent[a b&c]|$decodeURIComponent[a%20b%26c]")).toBe("a%20b%26c|a b&c")
  })

  test("$randomUUID", () => {
    expect(String(exec("$randomUUID"))).toMatch(/^[0-9a-f-]{36}$/)
  })
})
