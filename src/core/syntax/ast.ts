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

let indexed: { source: string; starts: number[] } | undefined

const lineStarts = (source: string): number[] => {
  if (indexed?.source === source) return indexed.starts
  const starts = [0]
  for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) starts.push(i + 1)
  indexed = { source, starts }
  return starts
}

export function locate(source: string, offset: number): { line: number; col: number } {
  const starts = lineStarts(source)
  const at = Math.min(offset, source.length)
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if ((starts[mid] as number) <= at) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, col: offset - (starts[lo] as number) + 1 }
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
