import { describe, expect, test } from "bun:test"
import { check, compile, parse, Registry, run, Scope, stdlib } from "@/core"
import type { Call } from "@/core/syntax/ast"
import { tokenize } from "@/core/syntax/lexer"

const registry = new Registry(...stdlib)
const exec = (source: string, options: Parameters<typeof run>[1] = {}) => run(compile(source, registry), options)
const error = async (p: () => unknown) => {
  try {
    await p()
  } catch (e) {
    return e as { message: string; code?: string }
  }
  return { message: "no error" }
}

describe("round 7 core: memory", () => {
  test("variables, arrays and JSON of one run hold at most memoryLimit characters", async () => {
    const e = await error(() =>
      exec("$arrayCreate[a]$loop[20;$arrayPush[a;$repeat[$randomString[1];1000000]]]$arrayLength[a]", {
        memoryLimit: 5_000_000,
      }),
    )
    expect(e.message).toContain("over the limit of 5000000")
    expect(e.code).toBe("limit")
    expect((await error(() => exec("$try[$let[a;$repeat[x;600]];caught]", { memoryLimit: 500 }))).message).toContain(
      "over the limit",
    )
    expect(
      (await error(() => exec("$jsonLoad[o;{}]$loop[20;$jsonSet[o;k$get[i];$repeat[x;100]];i]", { memoryLimit: 1000 })))
        .message,
    ).toContain("over the limit")
  })

  test("overwritten, deleted and discarded variables give their room back", () => {
    const options = { memoryLimit: 2_500_000 }
    expect(exec("$loop[50;$let[x;$repeat[a;$sum[1000000;$get[i]]]];i]ok", options)).toBe("ok")
    expect(exec("$let[x;$repeat[a;1000000]]$loop[50;$let[x;$repeat[b;1000000]]]ok", options)).toBe("ok")
    expect(exec("$loop[50;$let[y;$repeat[a;1000000]]$delete[y]]ok", options)).toBe(`${"true".repeat(50)}ok`)
    expect(exec("$localFunction[f;$let[y;$repeat[a;1000000]]]$loop[50;$callLocalFunction[f]]ok", options)).toBe("ok")
    expect(exec("$let[x;$repeat[a;1000000]]$loop[50;$scope[$let[x;$repeat[b;1000000]]]]ok", options)).toBe("ok")
  })

  test("a scope given to run() keeps counting across runs", () => {
    const scope = new Scope()
    expect(exec("$let[a;$repeat[x;600]]", { scope, memoryLimit: 1000 })).toBe("")
    expect(() => exec("$let[b;$repeat[x;600]]", { scope, memoryLimit: 1000 })).toThrow("over the limit")
  })

  test("a loop's output stops at the text limit while it grows", async () => {
    const e = await error(() => exec("$loop[30;$repeat[$randomString[1];1000000]]"))
    expect(e.message).toContain("Loop output is over the limit of 10000000")
  })
})

describe("round 7 core: positions", () => {
  test("operators after escaped characters point at their place in the source", () => {
    const source = String.raw`$if[\[\[\[ab == c;x;y]`
    const call = parse(source)[0] as Call
    const op = tokenize((call.args as Call["args"] & object)[0] ?? []).find((t) => t.kind === "op")
    expect(op?.span.start).toBe(source.indexOf("=="))
  })

  test("many errors are located in linear time", () => {
    const source = "$a ".repeat(40_000)
    const started = performance.now()
    expect(check(parse(source), registry, source)).toHaveLength(40_000)
    expect(performance.now() - started).toBeLessThan(3000)
  })
})
