export interface Span {
  start: number
  end: number
}

export interface Text {
  kind: "text"
  value: string
  span: Span
  escaped?: number[]
}

export interface Call {
  kind: "call"
  name: string
  args: Part[][] | null
  props: string[]
  negated: boolean
  silent: boolean
  span: Span
}

export type Part = Text | Call

export type BinaryOp = "&&" | "||" | "==" | "!=" | "<" | "<=" | ">" | ">="

export type Expr =
  | { kind: "operand"; parts: Part[]; quoted: boolean; span: Span }
  | { kind: "unary"; op: "!"; operand: Expr; span: Span }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr; span: Span }

export function locate(source: string, offset: number): { line: number; col: number } {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      line++
      lineStart = i + 1
    }
  }
  return { line, col: offset - lineStart + 1 }
}

export class DefeatError extends Error {
  readonly span?: Span
  readonly reason: string
  readonly code?: string

  constructor(message: string, span?: Span, source?: string, options?: ErrorOptions & { code?: string }) {
    const reason = message
    if (span && source !== undefined) {
      const { line, col } = locate(source, span.start)
      message += ` (at ${line}:${col})`
    }
    super(message, options)
    this.name = "DefeatError"
    this.span = span
    this.reason = reason
    this.code = options?.code
  }
}
