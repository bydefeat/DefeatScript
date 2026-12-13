import { describe, expect, test } from "bun:test"
import type { Call, Expr, Part } from "@/core/syntax/ast"
import { parse, parseExpr } from "@/core/syntax/parser"

const show = (parts: Part[]): string =>
  parts
    .map((p) => {
      if (p.kind === "text") return JSON.stringify(p.value)
      const flags = (p.negated ? "!" : "") + (p.silent ? "#" : "")
      const args = p.args === null ? "" : `(${p.args.map(show).join("; ")})`
      const props = p.props.map((x) => `.${x}`).join("")
      return `${flags}${p.name}${args}${props}`
    })
    .join(" ")

const showExpr = (e: Expr): string => {
  if (e.kind === "operand") return e.quoted ? `q${show(e.parts)}` : show(e.parts)
  if (e.kind === "unary") return `(!${showExpr(e.operand)})`
  return `(${showExpr(e.left)} ${e.op} ${showExpr(e.right)})`
}

const argsOf = (source: string, i = 0): Part[] => (parse(source)[0] as Call).args?.[i] ?? []

describe("parse", () => {
  test("plain text", () => {
    expect(show(parse("hello world"))).toBe('"hello world"')
    expect(parse("")).toEqual([])
  })

  test("calls with and without brackets", () => {
    expect(show(parse("a $ping b"))).toBe('"a " $ping " b"')
    expect(show(parse("$ping[]"))).toBe("$ping()")
    expect(show(parse("$sum[1;2;3]"))).toBe('$sum("1"; "2"; "3")')
  })

  test("nested calls and empty args", () => {
    expect(show(parse("$a[x$b[1;$c]y;]"))).toBe('$a("x" $b("1"; $c) "y"; )')
  })

  test("escapes", () => {
    expect(show(parse("\\$ping"))).toBe('"$ping"')
    expect(show(parse("$a[x\\;y;z\\]]"))).toBe('$a("x;y"; "z]")')
    expect(show(parse("end\\"))).toBe('"end\\\\"')
  })

  test("; ] and [ are plain text outside arguments", () => {
    expect(show(parse("a;b]c[d"))).toBe('"a;b]c[d"')
  })

  test("balanced brackets inside an argument are text", () => {
    expect(show(parse('$a[{"x":[1,2]};[link](url)]'))).toBe('$a("{\\"x\\":[1,2]}"; "[link](url)")')
    expect(show(parse("$a[[x;y]]"))).toBe('$a("[x;y]")')
    expect(() => parse("$a[[x]")).toThrow("Unclosed [")
  })

  test("$ not followed by a name stays text", () => {
    expect(show(parse("cost $5 or $"))).toBe('"cost $5 or $"')
  })

  test("negated and silent flags", () => {
    expect(show(parse("$!a $#b $!#c"))).toBe('!$a " " #$b " " !#$c')
  })

  test("property access", () => {
    expect(show(parse("$message.content.length"))).toBe("$message.content.length")
    expect(show(parse("$get[u].name"))).toBe('$get("u").name')
    expect(show(parse("Price $price. Done"))).toBe('"Price " $price ". Done"')
  })

  test("spans cover the source", () => {
    const [text, call] = parse("ab$x[1]") as [Part, Part]
    expect(text.span).toEqual({ start: 0, end: 2 })
    expect(call.span).toEqual({ start: 2, end: 7 })
  })

  test("unclosed bracket reports line and column", () => {
    expect(() => parse("ab$x[1")).toThrow("Unclosed [ (at 1:3)")
    expect(() => parse("a\n  $x[$y[1]")).toThrow("Unclosed [ (at 2:3)")
  })
})

describe("parseExpr", () => {
  const expr = (src: string) => showExpr(parseExpr(argsOf(`$if[${src}]`)))

  test("precedence: || below && below comparison", () => {
    expect(expr("a || b && c == d")).toBe('("a" || ("b" && ("c" == "d")))')
    expect(expr("a && b || c")).toBe('(("a" && "b") || "c")')
  })

  test("left associative", () => {
    expect(expr("1 < 2 < 3")).toBe('(("1" < "2") < "3")')
  })

  test("parentheses and not", () => {
    expect(expr("!(a || b) && !c")).toBe('((!("a" || "b")) && (!"c"))')
  })

  test("calls are operands, no spaces needed", () => {
    expect(expr("$get[x]>=10&&$ok")).toBe('(($get("x") >= "10") && $ok)')
  })

  test("text glued to a call forms one operand", () => {
    expect(expr("id$n == x")).toBe('("id" $n == "x")')
  })

  test("words without an operator merge into one string", () => {
    expect(expr("$msg == hello  world")).toBe('($msg == "hello" " " "world")')
  })

  test("quoted strings keep spaces and operators", () => {
    expect(expr('$a == "x && y"')).toBe('($a == q"x && y")')
  })

  test("! inside a word is text", () => {
    expect(expr("$a == hi!")).toBe('($a == "hi!")')
  })

  test("empty expression is an empty operand", () => {
    expect(expr("")).toBe("")
  })

  test("syntax errors", () => {
    expect(() => expr("a ==")).toThrow("Expected a value")
    expect(() => expr("(a")).toThrow("Expected )")
    expect(() => expr("a )")).toThrow("Unexpected token")
    expect(() => expr("&& a")).toThrow("Unexpected &&")
  })
})
