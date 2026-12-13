import { describe, expect, test } from "bun:test"
import { arg, check, compile, DefeatError, defineFunction, parse, Registry, run, stdlib } from "@/core"
import { registry } from "@/test/fixtures"

const errorsOf = (source: string, allowUnsafe = false) =>
  check(parse(source), registry(), source, { allowUnsafe }).map((e) => e.message)

describe("check", () => {
  test("valid script has no errors", () => {
    expect(errorsOf("$if[$sum[1;2] > 2;$upper[a];b]")).toEqual([])
  })

  test("unknown function with a suggestion", () => {
    expect(errorsOf("hi $sun[1]")).toEqual(["Unknown function $sun, did you mean $sum? (at 1:4)"])
    expect(errorsOf("$zzzzzz")).toEqual(["Unknown function $zzzzzz (at 1:1)"])
  })

  test("unknown functions inside arguments are found too", () => {
    expect(errorsOf("$upper[$nope]")).toEqual(["Unknown function $nope (at 1:8)"])
  })

  test("argument count", () => {
    expect(errorsOf("$upper")).toEqual(["$upper expects at least 1 argument(s), got 0 (at 1:1)"])
    expect(errorsOf("$upper[a;b]")).toEqual(["$upper expects at most 1 argument(s), got 2 (at 1:1)"])
    expect(errorsOf("$sum")).toEqual(["$sum expects at least 1 argument(s), got 0 (at 1:1)"])
    expect(errorsOf("$sum[1;2;3;4;5]")).toEqual([])
    expect(errorsOf("$if[a;b]")).toEqual([])
  })

  test("literal arguments are type checked", () => {
    expect(errorsOf("$sum[1;x]")).toEqual(['$sum expects a number for argument 2, got "x" (at 1:1)'])
    expect(errorsOf("$flag[yes]")).toEqual(['$flag expects a bool for argument 1, got "yes" (at 1:1)'])
    expect(errorsOf("$sum[$upper[1]]")).toEqual([])
  })

  test("expression syntax errors", () => {
    expect(errorsOf("$if[a ==;b]")[0]).toStartWith("Expected a value")
  })

  test("unsafe functions need allowUnsafe", () => {
    expect(errorsOf("$exec[ls]")).toEqual(["$exec is unsafe and disabled (enable allowUnsafe to use it) (at 1:1)"])
    expect(errorsOf("$exec[ls]", true)).toEqual([])
  })

  test("compile throws all errors at once", () => {
    try {
      compile("$nope $upper", registry())
      throw new Error("should have thrown")
    } catch (e) {
      expect(e).toBeInstanceOf(AggregateError)
      const errors = (e as AggregateError).errors
      expect(errors).toHaveLength(2)
      expect(errors[0]).toBeInstanceOf(DefeatError)
    }
  })
})

describe("defineFunction and Registry", () => {
  test("rejects bad names and argument order", () => {
    expect(() => defineFunction({ name: "sum", run: () => null })).toThrow('Invalid function name "sum"')
    expect(() => defineFunction({ name: "$a", args: [arg.string().rest(), arg.string()], run: () => null })).toThrow(
      "only the last argument can be rest",
    )
    expect(() => defineFunction({ name: "$a", args: [arg.enum([])], run: () => null })).toThrow("needs values")
  })

  test("enum arguments match case-insensitively and are checked at compile time", () => {
    const pick = defineFunction({ name: "$pick", args: [arg.enum(["Red", "Blue"])], run: (_c, v) => v })
    const reg = new Registry(pick, defineFunction({ name: "$text", args: [arg.string()], run: (_c, v) => v }))
    expect(run(compile("$pick[red]", reg))).toBe("Red")
    expect(() => compile("$pick[green]", reg)).toThrow("$pick expects one of Red, Blue for argument 1")
    expect(() => run(compile("$pick[$text[green]]", reg))).toThrow("expects one of Red, Blue")
  })

  test("brackets: false allows calling without brackets even with required args", () => {
    const f = defineFunction({ name: "$f", brackets: false, args: [arg.string()], run: (_c, v) => v ?? "ctx" })
    const reg = new Registry(f)
    expect(run(compile("$f", reg))).toBe("ctx")
    expect(run(compile("$f[x]", reg))).toBe("x")
    expect(() => compile("$f[]", reg)).toThrow("expects at least 1")
  })

  test("duplicate names are an error", () => {
    const f = defineFunction({ name: "$a", run: () => null })
    expect(() => new Registry(f, { name: "mod", functions: [f] })).toThrow("Function $a is already defined")
  })
})

test("DefeatError keeps the reason apart from the location and the registry knows modules", () => {
  const full = new Registry(...stdlib)
  const errors = check(parse("ok\n$nope"), full, "ok\n$nope")
  expect(errors[0]?.reason).toStartWith("Unknown function $nope")
  expect(errors[0]?.message).toContain("(at 2:1)")
  expect(full.moduleOf("$sum")).toBe("math")
})

test("snowflake literals in conditions keep every digit", () => {
  const exec = (code: string) => run(compile(code, new Registry(...stdlib)))
  expect(exec("$let[c;1440932641451933706]$if[$get[c]==1440932641451933706;y;n]")).toBe("y")
  expect(exec("$let[c;1440932641451933706]$if[$get[c]==1440932641451933707;y;n]")).toBe("n")
  expect(exec("$if[10==10.0;y;n] $if[2>1;y;n]")).toBe("y y")
})
