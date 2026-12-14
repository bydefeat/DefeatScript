import { type BinaryOp, type Call, DefeatError, type Expr, type Part, type Span } from "@/core/syntax/ast"
import { type Token, tokenize } from "@/core/syntax/lexer"

const BACKSLASH = 92
const DOLLAR = 36
const LBRACK = 91
const RBRACK = 93
const SEMI = 59
const DOT = 46
const BANG = 33
const HASH = 35

const isIdentStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const isIdent = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57)

/**
 * How deeply calls and parentheses may nest. Every later pass (checking, code generation, running) walks
 * the tree recursively, so an absurdly deep script is refused here with a clear error instead of
 * overflowing the stack somewhere further on.
 */
export const MAX_NESTING = 200
/** Operators in one condition: `a && b && …` nests one level per operator */
const MAX_OPERATORS = 1000

export function parse(source: string): Part[] {
  return new Parser(source).parts(false)
}

class Parser {
  private i = 0
  private nesting = 0

  private readonly src: string

  constructor(src: string) {
    this.src = src
  }

  parts(inArg: boolean, open?: Span): Part[] {
    const src = this.src
    const out: Part[] = []
    let depth = 0
    let buf = ""
    let bufStart = 0
    let escaped: number[] = []
    const flush = () => {
      const span = { start: bufStart, end: this.i }
      if (buf)
        out.push(escaped.length ? { kind: "text", value: buf, span, escaped } : { kind: "text", value: buf, span })
      buf = ""
      escaped = []
    }

    while (this.i < src.length) {
      const c = src.charCodeAt(this.i)
      if (c === BACKSLASH && this.i + 1 < src.length) {
        if (!buf) bufStart = this.i
        escaped.push(buf.length)
        buf += src[this.i + 1]
        this.i += 2
        continue
      }
      if (inArg && depth === 0 && (c === SEMI || c === RBRACK)) {
        flush()
        return out
      }
      if (inArg && c === LBRACK) depth++
      else if (inArg && c === RBRACK) depth--
      if (c === DOLLAR && this.callStarts()) {
        flush()
        out.push(this.call())
        continue
      }
      if (!buf) bufStart = this.i
      buf += src[this.i]
      this.i++
    }

    if (inArg) throw new DefeatError("Unclosed [", open, src)
    flush()
    return out
  }

  private code(at: number): number {
    return this.src.charCodeAt(at)
  }

  private callStarts(): boolean {
    let j = this.i + 1
    if (this.code(j) === BANG) j++
    if (this.code(j) === HASH) j++
    return isIdentStart(this.code(j))
  }

  private call(): Call {
    const start = this.i++
    let negated = false
    let silent = false
    if (this.code(this.i) === BANG) {
      negated = true
      this.i++
    }
    if (this.code(this.i) === HASH) {
      silent = true
      this.i++
    }
    const nameStart = this.i
    while (isIdent(this.code(this.i))) this.i++
    const name = `$${this.src.slice(nameStart, this.i)}`

    let args: Part[][] | null = null
    if (this.code(this.i) === LBRACK) {
      const open = { start, end: this.i + 1 }
      if (++this.nesting > MAX_NESTING)
        throw new DefeatError(`Calls are nested more than ${MAX_NESTING} levels deep`, open, this.src)
      this.i++
      args = []
      if (this.code(this.i) === RBRACK) this.i++
      else {
        for (;;) {
          args.push(this.parts(true, open))
          const delimiter = this.code(this.i++)
          if (delimiter === RBRACK) break
        }
      }
      this.nesting--
    }

    const props: string[] = []
    while (this.code(this.i) === DOT && isIdentStart(this.code(this.i + 1))) {
      const s = ++this.i
      while (isIdent(this.code(this.i))) this.i++
      props.push(this.src.slice(s, this.i))
    }

    return { kind: "call", name, args, props, negated, silent, span: { start, end: this.i } }
  }
}

const PRECEDENCE: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
}

export function parseExpr(parts: Part[], source?: string): Expr {
  const tokens = tokenize(parts)
  let k = 0
  let parens = 0
  let operators = 0
  const fail = (message: string, t: Token | undefined): never => {
    const last = parts[parts.length - 1]
    throw new DefeatError(message, t?.span ?? (last && { start: last.span.end, end: last.span.end }), source)
  }

  const primary = (): Expr => {
    const t = tokens[k++]
    if (!t) return fail("Expected a value", t)
    if (t.kind === "operand") return { kind: "operand", parts: t.parts, quoted: t.quoted, span: t.span }
    if (t.op === "!") {
      if (++parens > MAX_NESTING) return fail(`Negations are nested more than ${MAX_NESTING} levels deep`, t)
      const operand = primary()
      parens--
      return { kind: "unary", op: "!", operand, span: { start: t.span.start, end: operand.span.end } }
    }
    if (t.op === "(") {
      if (++parens > MAX_NESTING) return fail(`Parentheses are nested more than ${MAX_NESTING} levels deep`, t)
      const inner = binary(0)
      parens--
      const close = tokens[k++]
      if (close?.kind !== "op" || close.op !== ")") return fail("Expected )", close)
      return inner
    }
    return fail(`Unexpected ${t.op}`, t)
  }

  const binary = (min: number): Expr => {
    let left = primary()
    for (;;) {
      const t = tokens[k]
      if (t?.kind !== "op") break
      const p = PRECEDENCE[t.op]
      if (p === undefined || p <= min) break
      // a chain of operators nests as deep as it is long, in the parser and when it runs
      if (++operators > MAX_OPERATORS) return fail(`More than ${MAX_OPERATORS} operators in one condition`, t)
      k++
      const right = binary(p)
      left = {
        kind: "binary",
        op: t.op as BinaryOp,
        left,
        right,
        span: { start: left.span.start, end: right.span.end },
      }
    }
    return left
  }

  if (tokens.length === 0) {
    const span = parts[0]?.span ?? { start: 0, end: 0 }
    return { kind: "operand", parts: [], quoted: false, span }
  }
  const expr = binary(0)
  if (k < tokens.length) fail("Unexpected token", tokens[k])
  return expr
}
