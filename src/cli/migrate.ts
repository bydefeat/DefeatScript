import { writeFile } from "node:fs/promises"
import { collect, load, type Position, registry, where } from "@/cli/check"
import type { Registry } from "@/core"

export interface Note {
  offset: number
  message: string
}

export interface Migration {
  code: string
  changes: Note[]
  problems: Note[]
}

interface Match {
  start: number
  end: number
  name: string
  written: string
  negated: boolean
  silent: boolean
  count?: string
}

interface Cond {
  text: string
  ok: boolean
  compound?: "&&" | "||"
}

interface Emitted {
  text: string
  guard: string
  infix?: Cond
}

type Piece = { kind: "text"; value: string } | { kind: "call"; call: Emitted }

class Fail extends Error {
  readonly offset: number

  constructor(offset: number, message: string) {
    super(message)
    this.offset = offset
  }
}

const isIdentStart = (c: string | undefined) => c !== undefined && /[A-Za-z_]/.test(c)
const isIdent = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c)
const escText = (s: string) => s.replace(/[\\;[\]$]/g, "\\$&")
const OPS = new Set(["==", "!=", "<=", ">=", "<", ">"])

export function migrate(src: string, reg: Registry): Migration {
  const lower = new Map<string, string>()
  for (const n of reg.names()) lower.set(n.toLowerCase(), n)
  const changes: Note[] = []
  const problems: Note[] = []
  let i = 0

  const matchAt = (at: number): Match | undefined => {
    if (src[at] !== "$") return undefined
    let j = at + 1
    const negated = src[j] === "!"
    if (negated) j++
    const silent = src[j] === "#"
    if (silent) j++
    let count: string | undefined
    if (src.startsWith("@[", j)) {
      const close = src.indexOf("]", j)
      if (close === -1) return undefined
      count = src.slice(j + 2, close)
      j = close + 1
    }
    let end = j
    while (isIdent(src[end])) end++
    const written = src.slice(j, end)
    const name = lower.get(`$${written.toLowerCase()}`)
    return name ? { start: at, end, name, written, negated, silent, count } : undefined
  }

  const unknown = (at: number) => {
    let j = at + 1
    while (src[j] === "!" || src[j] === "#") j++
    let end = j
    while (isIdent(src[end])) end++
    let hint = ""
    for (let k = end - 1; k > j && !hint; k--) {
      const name = lower.get(`$${src.slice(j, k).toLowerCase()}`)
      if (name)
        hint = ` (the legacy syntax may read it as ${name} followed by "${src.slice(k, end)}": write ${name}\\${src.slice(k, end)})`
    }
    problems.push({
      offset: at,
      message: `$${src.slice(j, end)} is not a DefeatScript function; rename it, or escape it as \\$ if it is text${hint}`,
    })
  }

  let last = -1
  for (let k = src.indexOf("$"); k !== -1; k = src.indexOf("$", k + 1)) if (matchAt(k)) last = k

  const callStarts = (at: number) => {
    let j = at + 1
    if (src[j] === "!") j++
    if (src[j] === "#") j++
    return isIdentStart(src[j])
  }

  const literal = (inArg: boolean): string => {
    const c = src[i] as string
    if (c === "$" && callStarts(i)) unknown(i)
    if (inArg && c === "[") {
      changes.push({ offset: i, message: `escaped "[" (the legacy syntax does not nest brackets)` })
      return "\\["
    }
    return c
  }

  const guard = (name: string, opened: boolean): string => {
    const c = src[i]
    if ((!opened && c === "[") || (c === "." && isIdentStart(src[i + 1]))) {
      changes.push({ offset: i, message: `escaped "${c}" after ${name} so it stays text` })
      i++
      return `\\${c}`
    }
    return ""
  }

  const normal = (): string => {
    const start = i
    let out = ""
    for (;;) {
      const c = src[i]
      if (c === undefined) throw new Fail(start, "missing ]")
      if (c === "\\") {
        out += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (c === ";" || c === "]") return out
      const m = matchAt(i)
      if (m) {
        const r = call(m)
        out += r.text + r.guard
        continue
      }
      out += literal(true)
      i++
    }
  }

  const operand = (pieces: Piece[], at: number): Cond => {
    const texts = pieces.flatMap((p) => (p.kind === "text" ? [p.value] : []))
    const raw = texts.join("")
    const textual = pieces.every((p) => p.kind === "text")
    const first = pieces[0]
    const special =
      texts.some((t) => /[()<>]|[=!]=|&&|\|\||\s\s|[\t\r\n]|\s[!"]/.test(t)) ||
      (first?.kind === "text" && /^\s*[!"]/.test(first.value))
    const t = raw.trim()
    const literalDiffers =
      textual && (t === "" || t === "null" || (!Number.isNaN(Number(t)) && String(Number(t)) !== t))
    const plain = pieces.map((p) => (p.kind === "text" ? escText(p.value) : p.call.text + p.call.guard)).join("")
    if (!special && !literalDiffers) return { text: plain, ok: true }
    if (textual && !raw.includes('"')) {
      if (t !== "") changes.push({ offset: at, message: `quoted condition operand "${raw}" to keep it as text` })
      return { text: `"${escText(raw)}"`, ok: true }
    }
    problems.push({
      offset: at,
      message: `condition operand "${raw}" contains operators, quotes or spacing that DefeatScript reads differently; check it by hand`,
    })
    return { text: plain, ok: false }
  }

  const condition = (): Cond => {
    const start = i
    let pieces: Piece[] = []
    let lhs: Piece[] | undefined
    let op: string | undefined
    let rhsAt = start
    const text = (s: string) => {
      const prev = pieces[pieces.length - 1]
      if (prev?.kind === "text") prev.value += s
      else pieces.push({ kind: "text", value: s })
    }
    for (;;) {
      const c = src[i]
      if (c === undefined) throw new Fail(start, "missing ]")
      if (c === "\\") {
        text(src[i + 1] ?? "")
        i += 2
        continue
      }
      if (c === ";" || c === "]") break
      const m = matchAt(i)
      if (m) {
        pieces.push({ kind: "call", call: call(m) })
        continue
      }
      if (op === undefined) {
        const found = [src.slice(i, i + 2), c].find((x) => OPS.has(x))
        if (found) {
          op = found
          lhs = pieces
          pieces = []
          i += found.length
          rhsAt = i
          continue
        }
      }
      if (c === "$" && callStarts(i)) {
        unknown(i)
        pieces.push({ kind: "call", call: { text: "$", guard: "" } })
      } else text(c)
      i++
    }
    if (lhs && op) {
      const l = operand(lhs, start)
      const r = operand(pieces, rhsAt)
      return { text: `${l.text}${op}${r.text}`, ok: l.ok && r.ok }
    }
    if (pieces.length === 0) return { text: "", ok: true }
    const solid = pieces.filter((p) => !(p.kind === "text" && p.value.trim() === ""))
    const only = solid[0]
    if (solid.length === 1 && only?.kind === "call" && only.call.infix && !only.call.guard) {
      changes.push({ offset: start, message: "converted $and/$or to && / ||" })
      return only.call.infix
    }
    if (
      solid.length === 1 &&
      only?.kind === "text" &&
      (only.value.trim() === "true" || only.value.trim() === "false")
    ) {
      return { text: escText(only.value), ok: true }
    }
    const o = operand(pieces, start)
    changes.push({
      offset: start,
      message: `added "== true" (the legacy syntax only accepts the exact text true here)`,
    })
    return { text: `${o.text.trim()} == true`, ok: o.ok }
  }

  const call = (m: Match): Emitted => {
    const start = i
    i = m.end
    const def = reg.get(m.name)
    if (!def) throw new Fail(start, `unknown function ${m.name}`)
    if (m.count !== undefined)
      problems.push({ offset: start, message: "the $@[...] count syntax has no DefeatScript equivalent" })
    if (m.written !== m.name.slice(1)) changes.push({ offset: start, message: `$${m.written} -> ${m.name}` })
    let text =
      m.count !== undefined
        ? src.slice(start, m.end)
        : `$${m.negated ? "!" : ""}${m.silent ? "#" : ""}${m.name.slice(1)}`
    const specs = def.args ?? []
    if (src[i] !== "[" || (specs.length === 0 && !def.ignoreArgs)) return { text, guard: guard(m.name, false) }
    i++
    const fields: string[] = []
    const conds: Cond[] = []
    for (let f = 0; f < specs.length; f++) {
      const spec = specs[f] as (typeof specs)[number]
      const isCond = spec.kind === "expr" || spec.kind === "lazyExpr"
      for (;;) {
        if (isCond) {
          const c = condition()
          conds.push(c)
          fields.push(c.text)
        } else fields.push(normal())
        i++
        if (!spec.isRest || src[i - 1] !== ";") break
      }
      if (src[i - 1] !== ";") break
      if (f === specs.length - 1) throw new Fail(start, `${m.name} expects ${specs.length} argument(s) at most`)
    }
    if (def.ignoreArgs) return { text: src.slice(start, i), guard: guard(m.name, true) }
    text += `[${fields.join(";")}]`
    let infix: Cond | undefined
    if (
      (m.name === "$and" || m.name === "$or") &&
      !m.negated &&
      !m.silent &&
      conds.length &&
      conds.every((c) => c.ok)
    ) {
      const op = m.name === "$and" ? "&&" : "||"
      infix = {
        text: conds.map((c) => (c.compound && c.compound !== op ? `(${c.text})` : c.text)).join(` ${op} `),
        ok: true,
        compound: conds.length > 1 ? op : conds[0]?.compound,
      }
    }
    return { text, guard: guard(m.name, true), infix }
  }

  try {
    let out = ""
    while (i < src.length) {
      const c = src[i] as string
      if (c === "\\") {
        if (i < last) {
          out += src.slice(i, i + 2)
          i += 2
        } else {
          changes.push({ offset: i, message: `doubled "\\" (literal after the last function in the legacy syntax)` })
          out += "\\\\"
          i++
        }
        continue
      }
      const m = matchAt(i)
      if (m) {
        const r = call(m)
        out += r.text + r.guard
        continue
      }
      out += literal(false)
      i++
    }
    return { code: out, changes, problems }
  } catch (e) {
    if (!(e instanceof Fail)) throw e
    return { code: src, changes: [], problems: [{ offset: e.offset, message: `${e.message}; left unchanged` }] }
  }
}

export interface FileNote extends Position {
  message: string
  problem: boolean
}

export interface FileMigration {
  path: string
  diff: { before: string; after: string }[]
  notes: FileNote[]
  changed: boolean
}

const embed = (text: string, code: string, next: string): string | undefined => {
  const at = text.indexOf(code)
  const q = text[at - 1]
  if (at <= 0 || text.indexOf(code, at + 1) !== -1 || !q || !"\"'`".includes(q) || text[at + code.length] !== q)
    return undefined
  if (code.includes("\\") || code.includes(q) || code.includes("${")) return undefined
  let lit = next.replaceAll("\\", "\\\\").replaceAll(q, `\\${q}`)
  if (q === "`") lit = lit.replaceAll("${", "\\${")
  else if (/[\r\n]/.test(lit)) return undefined
  return text.slice(0, at) + lit + text.slice(at + code.length)
}

export async function migrateFiles(targets: string[], write: boolean): Promise<FileMigration[]> {
  const reg = registry()
  const out: FileMigration[] = []
  for (const path of await collect(targets)) {
    const file = await load(path).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
    if (file instanceof Error) {
      out.push({
        path,
        diff: [],
        notes: [{ line: 1, col: 1, exact: true, message: file.message, problem: true }],
        changed: false,
      })
      continue
    }
    const result: FileMigration = { path, diff: [], notes: [], changed: false }
    let text = file.text
    for (const { code } of file.commands) {
      if (typeof code !== "string") continue
      const m = migrate(code, reg)
      const note = (problem: boolean) => (n: Note) =>
        result.notes.push({ ...where(file.text, code, n.offset), message: n.message, problem })
      m.changes.forEach(note(false))
      m.problems.forEach(note(true))
      if (m.code === code) continue
      result.diff.push({ before: code, after: m.code })
      const next = path.endsWith(".ds") ? m.code : embed(text, code, m.code)
      if (next === undefined) {
        note(true)({ offset: 0, message: "could not rewrite this embedded code in place; apply the diff by hand" })
        continue
      }
      text = next
      result.changed = true
    }
    if (write && result.changed) await writeFile(path, text)
    out.push(result)
  }
  return out
}
