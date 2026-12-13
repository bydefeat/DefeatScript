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
    expect(await exec("$loop[3;$get[i],;i]")).toBe("1,2,3,")
    expect(exec("$loop[0;x]")).toBe("")
  })

  test("$loop stays synchronous", () => {
    expect(exec("$loop[3;x]")).toBe("xxx")
  })

  test("$continue and $break", () => {
    expect(exec("$loop[5;$if[$get[i] == 2;$continue]$if[$get[i] == 4;$break]$get[i];i]")).toBe("13")
  })

  test("$while re-evaluates its condition", () => {
    expect(exec("$let[n;0]$while[$get[n] < 3;$let[n;$sum[$get[n];1]]$get[n]]")).toBe("123")
  })

  test("$return inside a loop leaves the script", () => {
    expect(exec("$loop[5;$if[$get[i] == 2;$return[done]]$get[i];i]after")).toBe("done")
  })

  test("$try catches errors and exposes the message", () => {
    expect(exec("$try[$error[bad];caught: $get[e];e]")).toBe("caught: bad")
    expect(exec("$try[fine;caught]")).toBe("fine")
    expect(exec("$try[$sum[$jsonParse[x]]]rest")).toBe("rest")
  })

  test("$try restores scope after an error inside a loop", () => {
    expect(exec("$let[x;1]$try[$loop[2;$let[y;2]$error[e]]]$get[x]$get[y]")).toBe("1")
  })

  test("$try works with async code", async () => {
    expect(await exec("$try[$wait[1]$error[late];caught $get[e];e]")).toBe("caught late")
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
    expect(exec("$let[a;1]$has[a] $has[b] $delete[a]$has[a]")).toBe("true false false")
  })

  test("$typeof", () => {
    expect(exec("$typeof[$sum[1]] $typeof[x] $typeof[$array[]] $typeof[$get[none]] $typeof[$has[a]]")).toBe(
      "number string array null boolean",
    )
  })
})

describe("string", () => {
  test("case and trim", () => {
    expect(exec("$toUpperCase[abc] $toLowerCase[ABC] $toTitleCase[hello wORLD] [$trim[  x  ]]")).toBe(
      "ABC abc Hello World [x]",
    )
  })

  test("$charCount counts emoji as one", () => {
    expect(exec("$charCount[héllo👋]")).toBe("6")
  })

  test("$replace all or n times", () => {
    expect(exec("$replace[a-b-c;-;+]|$replace[a-b-c;-;+;1]|$replace[abc;;x]")).toBe("a+b+c|a+b-c|abc")
  })

  test("slicing and searching", () => {
    expect(exec("$sliceText[hello;1;3] $startsWith[hello;he] $endsWith[hello;x] $checkContains[hello;x;ll]")).toBe(
      "el true false true",
    )
  })

  test("padding, repeat, reverse", () => {
    expect(exec("$padStart[7;3;0] $padEnd[a;3;.] $repeat[ab;2] $reverseText[abc]")).toBe("007 a.. abab cba")
  })

  test("$splitText returns an array", () => {
    expect(exec("$arrayLength[$splitText[a,b,c;,]]")).toBe("3")
  })

  test("$randomString", () => {
    expect(String(exec("$randomString[12]"))).toMatch(/^[A-Za-z0-9]{12}$/)
  })
})

describe("math", () => {
  test("arithmetic", () => {
    expect(exec("$sum[1;2;3] $sub[10;3;2] $multi[2;3;4] $divide[9;2] $modulo[7;3] $pow[2;10]")).toBe(
      "6 5 24 4.5 1 1024",
    )
  })

  test("rounding and helpers", () => {
    expect(exec("$round[3.14159;2] $round[2.5] $floor[2.9] $ceil[2.1] $trunc[-2.7] $abs[-4] $sqrt[16]")).toBe(
      "3.14 3 2 3 -2 4 4",
    )
    expect(exec("$min[3;1;2] $max[3;1;2] $isNumber[12] $isNumber[x]")).toBe("1 3 true false")
  })

  test("$randomNumber is an integer in range", () => {
    for (let i = 0; i < 50; i++) {
      const n = Number(exec("$randomNumber[1;3]"))
      expect([1, 2, 3]).toContain(n)
    }
  })
})

describe("array", () => {
  test("create, read, join", () => {
    expect(exec("$let[a;$array[x;y;z]]$arrayLength[$get[a]] $arrayAt[$get[a];-1] $arrayJoin[$get[a];-]")).toBe(
      "3 z x-y-z",
    )
  })

  test("accepts JSON text as an array", () => {
    expect(exec('$arrayLength[["a",1]]')).toBe("2")
    expect(() => exec("$arrayLength[nope]")).toThrow("$arrayLength expects a array for argument 1")
  })

  test("immutable updates", () => {
    expect(exec("$let[a;$array[1]]$arrayPush[$get[a];2;3] $get[a]")).toBe("[1,2,3] [1]")
  })

  test("search, slice, order", () => {
    expect(
      exec("$let[a;$array[3;1;2;1]]$arrayIncludes[$get[a];2] $arrayIndexOf[$get[a];1] $arraySlice[$get[a];1;3]"),
    ).toBe("true 1 [1,2]")
    expect(exec("$arraySort[$array[10;9;1]] $arrayReverse[$array[a;b]] $arrayUnique[$array[a;b;a]]")).toBe(
      '[1,9,10] ["b","a"] ["a","b"]',
    )
    expect(exec("$arrayConcat[$array[1];$array[2;3]]")).toBe("[1,2,3]")
  })

  test("$arrayMap and $arrayFilter", () => {
    expect(exec("$arrayMap[$array[1;2;3];n;$multi[$get[n];2]]")).toBe("[2,4,6]")
    expect(exec("$arrayFilter[$array[1;2;3;4];n;$modulo[$get[n];2] == 0]")).toBe("[2,4]")
    expect(exec("$arrayMap[$array[1;2;3];n;$if[$get[n] == 2;$break]$get[n]]")).toBe('["1"]')
  })

  test("$arrayRandomValue picks an element", () => {
    expect(["a", "b"]).toContain(String(exec("$arrayRandomValue[$array[a;b]]")))
  })
})

describe("json", () => {
  test("parse and read with property access or path", () => {
    expect(exec('$let[u;$jsonParse[{"a":{"b":[1,2]}}]]$get[u].a.b $jsonGet[$get[u];a.b.1] $jsonHas[$get[u];a.x]')).toBe(
      "[1,2] 2 false",
    )
  })

  test("set and delete return new values", () => {
    expect(exec('$let[u;$jsonParse[{"a":1}]]$jsonSet[$get[u];b.c;2] $get[u]')).toBe('{"a":1,"b":{"c":2}} {"a":1}')
    expect(exec('$jsonDelete[{"a":1,"b":2};a] $jsonSet[[1,2];1;x] $jsonDelete[[1,2,3];0]')).toBe(
      '{"b":2} [1,"x"] [2,3]',
    )
  })

  test("keys, values, stringify, isJSON", () => {
    expect(exec('$jsonKeys[{"a":1,"b":2}] $jsonValues[{"a":1}] $jsonStringify[$array[1]] $isJSON[{] $isJSON[[]]')).toBe(
      '["a","b"] [1] [1] false true',
    )
  })

  test("blocks prototype pollution", () => {
    expect(() => exec("$jsonSet[{};__proto__.isAdmin;true]")).toThrow('Key "__proto__" is not allowed')
    expect(() => exec("$jsonSet[{};a.constructor;x]")).toThrow('Key "constructor" is not allowed')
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
