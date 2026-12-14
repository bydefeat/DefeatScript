import type { Registry } from "@/core/define"
import { type Call, DefeatError, type Part } from "@/core/syntax/ast"
import { parseExpr } from "@/core/syntax/parser"

export interface CheckOptions {
  allowUnsafe?: boolean
  /** Refuse admin functions, which act on the whole bot rather than the guild a script runs for. */
  sandbox?: boolean
}

export function check(ast: Part[], registry: Registry, source: string, options: CheckOptions = {}): DefeatError[] {
  const errors: DefeatError[] = []
  const report = (message: string, call: Call) => errors.push(new DefeatError(message, call.span, source))

  const visit = (parts: Part[]) => {
    for (const p of parts) if (p.kind === "call") visitCall(p)
  }

  // suggestions cost a comparison with every function name: a few are plenty
  let suggestions = 0
  const visitCall = (c: Call) => {
    const given = c.args ?? []
    const def = registry.get(c.name)
    if (!def) {
      const hint = suggestions++ < 20 ? suggest(c.name, registry.names()) : undefined
      report(`Unknown function ${c.name}${hint ? `, did you mean ${hint}?` : ""}`, c)
      given.forEach(visit)
      return
    }
    if (def.tier === "unsafe" && !options.allowUnsafe) {
      report(`${c.name} is unsafe and disabled (enable allowUnsafe to use it)`, c)
    }
    if (def.tier === "admin" && options.sandbox) {
      report(`${c.name} acts on the whole bot and is disabled in sandbox mode`, c)
    }
    if (def.ignoreArgs) return

    const specs = def.args ?? []
    const last = specs[specs.length - 1]
    const max = last?.isRest ? Number.POSITIVE_INFINITY : specs.length
    let min = 0
    specs.forEach((s, i) => {
      if (!s.isOptional) min = i + 1
    })
    if (c.args === null && def.brackets === false) min = 0
    if (given.length < min) report(`${c.name} expects at least ${min} argument(s), got ${given.length}`, c)
    else if (given.length > max) report(`${c.name} expects at most ${max} argument(s), got ${given.length}`, c)

    given.forEach((parts, i) => {
      const spec = specs[Math.min(i, specs.length - 1)]
      if (spec?.kind === "expr" || spec?.kind === "lazyExpr") {
        try {
          parseExpr(parts, source)
        } catch (e) {
          if (e instanceof DefeatError) errors.push(e)
          else throw e
        }
      } else if ((spec?.kind === "number" || spec?.kind === "bool") && parts.every((p) => p.kind === "text")) {
        const text = parts.map((p) => (p.kind === "text" ? p.value : "")).join("")
        const empty = text === "" && spec.isOptional
        const ok =
          spec.kind === "number"
            ? text.trim() !== "" && !Number.isNaN(Number(text))
            : text === "true" || text === "false"
        if (!ok && !empty) report(`${c.name} expects a ${spec.kind} for argument ${i + 1}, got "${text}"`, c)
      } else if (spec?.kind === "enum" && parts.every((p) => p.kind === "text")) {
        const text = parts.map((p) => (p.kind === "text" ? p.value : "")).join("")
        if (!(text === "" && spec.isOptional) && !matchEnum(spec.values ?? [], text)) {
          report(`${c.name} expects one of ${(spec.values ?? []).join(", ")} for argument ${i + 1}, got "${text}"`, c)
        }
      }
      visit(parts)
    })
  }

  visit(ast)
  return errors
}

function suggest(name: string, names: Iterable<string>): string | undefined {
  let best: string | undefined
  let bestDistance = 3
  if (name.length > 64) return undefined
  for (const candidate of names) {
    // the distance is at least the difference in length
    if (Math.abs(candidate.length - name.length) >= bestDistance) continue
    const d = distance(name.toLowerCase(), candidate.toLowerCase())
    if (d < bestDistance) {
      best = candidate
      bestDistance = d
    }
  }
  return best
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost)
    }
    prev = cur
  }
  return prev[b.length] as number
}

export const matchEnum = (values: readonly string[], text: string): string | undefined => {
  const lower = text.toLowerCase()
  return values.find((v) => v.toLowerCase() === lower)
}
