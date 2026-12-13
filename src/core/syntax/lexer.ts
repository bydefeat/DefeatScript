import type { Part, Span } from "@/core/syntax/ast"

export type Token =
  { kind: "op"; op: string; span: Span } | { kind: "operand"; parts: Part[]; quoted: boolean; span: Span }

const TWO_CHAR_OPS = new Set(["&&", "||", "==", "!=", "<=", ">="])
const ONE_CHAR_OPS = new Set(["<", ">", "(", ")"])
const QUOTE = 34

export function tokenize(parts: Part[]): Token[] {
  const tokens: Token[] = []
  let cur: Part[] = []
  let text = ""
  let start = 0
  let end = 0

  const flushText = () => {
    if (text) cur.push({ kind: "text", value: text, span: { start, end } })
    text = ""
  }
  const close = () => {
    flushText()
    if (cur.length) {
      const first = cur[0] as Part
      tokens.push({ kind: "operand", parts: cur, quoted: false, span: { start: first.span.start, end } })
    }
    cur = []
  }
  const opening = () => cur.length === 0 && text === ""

  for (const part of parts) {
    if (part.kind === "call") {
      flushText()
      cur.push(part)
      end = part.span.end
      continue
    }
    const s = part.value
    const base = part.span.start
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      const at = base + i
      if (part.escaped?.includes(i)) {
        if (!text) start = at
        text += s[i]
        end = at + 1
        continue
      }
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        close()
        continue
      }
      const two = s.slice(i, i + 2)
      if (TWO_CHAR_OPS.has(two) && !part.escaped?.includes(i + 1)) {
        close()
        tokens.push({ kind: "op", op: two, span: { start: at, end: at + 2 } })
        i++
        continue
      }
      const ch = s[i] as string
      if (ONE_CHAR_OPS.has(ch) || (ch === "!" && opening())) {
        close()
        tokens.push({ kind: "op", op: ch, span: { start: at, end: at + 1 } })
        continue
      }
      if (c === QUOTE && opening()) {
        const stop = s.indexOf('"', i + 1)
        if (stop !== -1) {
          const span = { start: at, end: base + stop + 1 }
          tokens.push({
            kind: "operand",
            parts: [{ kind: "text", value: s.slice(i + 1, stop), span }],
            quoted: true,
            span,
          })
          i = stop
          continue
        }
      }
      if (!text) start = at
      text += ch
      end = at + 1
    }
  }
  close()
  return mergeAdjacentOperands(tokens)
}

function mergeAdjacentOperands(tokens: Token[]): Token[] {
  const out: Token[] = []
  for (const t of tokens) {
    const prev = out[out.length - 1]
    if (t.kind === "operand" && prev?.kind === "operand" && !t.quoted && !prev.quoted) {
      prev.parts.push({ kind: "text", value: " ", span: { start: prev.span.end, end: t.span.start } }, ...t.parts)
      prev.span = { start: prev.span.start, end: t.span.end }
      continue
    }
    out.push(t)
  }
  return out
}
