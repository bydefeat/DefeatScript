import { describe, expect, test } from "bun:test"
import { arg, check, compile, DefeatError, defineFunction, parse, Registry } from "@/core"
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
    expect(() =>
      defineFunction({ name: "$a", args: [arg.string().optional(), arg.string()], run: () => null }),
    ).toThrow("a required argument cannot follow an optional one")
  })

  test("duplicate names are an error", () => {
    const f = defineFunction({ name: "$a", run: () => null })
    expect(() => new Registry(f, { name: "mod", functions: [f] })).toThrow("Function $a is already defined")
  })
})
