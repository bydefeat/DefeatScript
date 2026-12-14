import type { Part, Span } from "@/core/syntax/ast"

export type Token =
  { kind: "op"; op: string; span: Span } | { kind: "operand"; parts: Part[]; quoted: boolean; span: Span }

const TWO_CHAR_OPS = new Set(["&&", "||", "==", "!=", "<=", ">="])
const ONE_CHAR_OPS = new Set(["<", ">", "(", ")"])
const QUOTE = 34

type Item = { kind: "char"; ch: string; at: number; escaped: boolean } | { kind: "call"; part: Part }

/** The parts as one stream of characters and calls, which lets quotes and operators span across calls. */
function items(parts: Part[]): Item[] {
  const out: Item[] = []
  for (const part of parts) {
    if (part.kind === "call") out.push({ kind: "call", part })
    else {
      const escaped = new Set(part.escaped)
      for (let i = 0; i < part.value.length; i++)
        out.push({
          kind: "char",
          ch: part.value[i] as string,
          at: part.span.start + i,
          escaped: escaped.has(i),
        })
    }
  }
  return out
}

const isQuote = (it: Item | undefined) => it?.kind === "char" && !it.escaped && it.ch.charCodeAt(0) === QUOTE

export function tokenize(parts: Part[]): Token[] {
  const tokens: Token[] = []
  const stream = items(parts)
  let cur: Part[] = []
  let text = ""
  let start = 0
  let end = 0

  const flushText = (into: Part[]) => {
    if (text) into.push({ kind: "text", value: text, span: { start, end } })
    text = ""
  }
  const close = () => {
    flushText(cur)
    if (cur.length) {
      const first = cur[0] as Part
      tokens.push({ kind: "operand", parts: cur, quoted: false, span: { start: first.span.start, end } })
    }
    cur = []
  }
  const opening = () => cur.length === 0 && text === ""
  const addChar = (ch: string, at: number) => {
    if (!text) start = at
    text += ch
    end = at + 1
  }

  for (let i = 0; i < stream.length; i++) {
    const it = stream[i] as Item
    if (it.kind === "call") {
      flushText(cur)
      cur.push(it.part)
      end = it.part.span.end
      continue
    }
    const { ch, at } = it
    if (it.escaped) {
      addChar(ch, at)
      continue
    }
    const c = ch.charCodeAt(0)
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      close()
      continue
    }
    const next = stream[i + 1]
    const two = next?.kind === "char" && !next.escaped ? ch + next.ch : ""
    if (TWO_CHAR_OPS.has(two)) {
      close()
      tokens.push({ kind: "op", op: two, span: { start: at, end: at + 2 } })
      i++
      continue
    }
    if (ONE_CHAR_OPS.has(ch) || (ch === "!" && opening())) {
      close()
      tokens.push({ kind: "op", op: ch, span: { start: at, end: at + 1 } })
      continue
    }
    if (c === QUOTE && opening()) {
      let stop = i + 1
      while (stop < stream.length && !isQuote(stream[stop])) stop++
      if (stop < stream.length) {
        // a quoted operand: everything up to the closing quote, $calls included, is one string
        const quoted: Part[] = []
        for (let k = i + 1; k < stop; k++) {
          const q = stream[k] as Item
          if (q.kind === "call") {
            flushText(quoted)
            quoted.push(q.part)
          } else addChar(q.ch, q.at)
        }
        flushText(quoted)
        const span = { start: at, end: (stream[stop] as Item & { kind: "char" }).at + 1 }
        if (quoted.length === 0) quoted.push({ kind: "text", value: "", span })
        tokens.push({ kind: "operand", parts: quoted, quoted: true, span })
        i = stop
        continue
      }
    }
    addChar(ch, at)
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
