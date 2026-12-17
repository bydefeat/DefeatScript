import { type CheckOptions, check, matchEnum } from "@/core/check"
import type { Arg, Registry } from "@/core/define"
import {
  type Compiled,
  Ctx,
  callLimits,
  type MaybePromise,
  type Program,
  type Result,
  Signal,
  then,
} from "@/core/runtime/run"
import { type TraceEvent, type TraceRun, traceLimits, traceRedacts, traceText } from "@/core/runtime/trace"
import { looseEquals, numeric, stringify, truthy, type Value } from "@/core/runtime/value"
import { MAX_ARRAY, MAX_STRING } from "@/core/stdlib/limits"
import { type Call, DefeatError, type Expr, type Part, type Span } from "@/core/syntax/ast"
import { parse, parseExpr } from "@/core/syntax/parser"

export type CompileOptions = CheckOptions

export function compile(source: string, registry: Registry, options: CompileOptions = {}): Program {
  const ast = parse(source)
  const errors = check(ast, registry, source, options)
  if (errors.length) {
    throw new AggregateError(errors, `${errors.length} error(s):\n${errors.map((e) => e.message).join("\n")}`)
  }
  return { source, code: new Codegen(registry, source).parts(ast) }
}

type ArgFn = (ctx: Ctx) => MaybePromise<unknown>

class Codegen {
  private readonly registry: Registry
  private readonly source: string

  constructor(registry: Registry, source: string) {
    this.registry = registry
    this.source = source
  }

  parts(parts: Part[]): Compiled {
    if (parts.length === 0) return () => ""
    if (parts.length === 1) return this.part(parts[0] as Part)
    const fns = parts.map((p) => this.part(p))
    return (ctx) => concat(fns, ctx, 0, "")
  }

  private part(p: Part): Compiled {
    if (p.kind === "text") {
      const value = p.value
      return () => value
    }
    return this.call(p)
  }

  private call(call: Call): Compiled {
    const def = this.registry.get(call.name)
    if (!def) throw new DefeatError(`Unknown function ${call.name}`, call.span, this.source)
    const specs = def.args ?? []
    const given = call.args ?? []

    const argFns: ArgFn[] = []
    if (def.ignoreArgs) {
      const text = this.source.slice(call.span.start, call.span.end)
      argFns.push(() => text)
    } else
      specs.forEach((spec, i) => {
        if (spec.isRest) {
          const rest = given.slice(i).map((parts, j) => this.arg(spec, parts, call, i + j))
          argFns.push((ctx) => evalAll(rest, ctx, 0, new Array(rest.length)))
        } else argFns.push(this.arg(spec, given[i], call, i))
      })

    const { name, span, props, negated, silent } = call
    const source = this.source
    const fn = def.run

    const invoke = (ctx: Ctx, args: unknown[] | Signal): MaybePromise<Result | undefined | void> => {
      if (args instanceof Signal) return args
      try {
        const r = fn(ctx, ...args)
        return r instanceof Promise ? r.catch((e) => Promise.reject(wrap(e))) : r
      } catch (e) {
        throw wrap(e)
      }
    }
    const wrap = (e: unknown) => {
      if (e instanceof DefeatError && e.span) return e
      const reason = e instanceof DefeatError ? e.reason : e instanceof Error ? e.message : String(e)
      const named = reason.startsWith(`${name}:`) || reason.startsWith(`${name} `)
      const code = e instanceof DefeatError ? e.code : undefined
      return new DefeatError(named ? reason : `${name}: ${reason}`, span, source, { cause: e, code })
    }

    const finish = (r: Result | undefined | void): Result => {
      if (r instanceof Signal) return r
      let v: Value = r ?? null
      sizeCheck(name, v, span, source)
      if (props.length && (typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
        return negated ? "" : `${stringify(v)}.${props.join(".")}`
      for (const key of props) {
        v =
          v !== null && typeof v === "object" && Object.hasOwn(v, key)
            ? ((v as Record<string, Value>)[key] ?? null)
            : null
      }
      return negated ? "" : v
    }

    const written = (i: number) => {
      const parts = given[i]
      const first = parts?.[0]
      const last = parts?.at(-1)
      return first && last ? source.slice(first.span.start, last.span.end) : ""
    }
    const shown = (args: unknown[], secrets: string[]): string[] => {
      const out = args.flatMap((v, i) => (specs[i]?.isRest && Array.isArray(v) ? v : [v]))
      while (out.length && out.at(-1) === undefined) out.pop()
      return out.map((v, i) => (typeof v === "function" ? written(i) : traceText(v, secrets)))
    }

    const traced = (ctx: Ctx, emit: (event: TraceEvent) => void, run: TraceRun): MaybePromise<Result> => {
      const parent = ctx.traceParent
      const depth = ctx.traceDepth
      if (run.calls >= traceLimits.events) {
        if (!run.truncated) {
          run.truncated = true
          const id = ++run.calls
          const { run: runId, command, file } = run
          emit({ run: runId, command, file, id, parent, fn: "truncated", span, depth, args: [], ms: 0 })
        }
        return then(
          then(evalAll(argFns, ctx, 0, new Array(argFns.length)), (args) => invoke(ctx, args)),
          finish,
        )
      }
      const id = ++run.calls
      ctx.traceParent = id
      ctx.traceDepth = depth + 1
      const started = performance.now()
      let values: unknown[] | undefined
      const done = (r: Result | undefined, failed: boolean, error?: unknown) => {
        ctx.traceParent = parent
        ctx.traceDepth = depth
        const args = values ? shown(values, run.secrets) : given.map((_, i) => traceText(written(i), run.secrets))
        const hidden = traceRedacts(name, values ?? args)
        if (hidden && name !== "$env") args.fill("***", 1)
        const event: TraceEvent = {
          run: run.run,
          command: run.command,
          file: run.file,
          id,
          parent,
          fn: name,
          span,
          depth,
          args,
          ms: performance.now() - started,
        }
        if (failed) event.error = traceText(error instanceof Error ? error.message : String(error), run.secrets)
        else if (r instanceof Signal) event.signal = r.type
        else event.result = hidden ? "***" : traceText(r, run.secrets)
        try {
          emit(event)
        } catch {}
      }
      try {
        const r = then(
          then(evalAll(argFns, ctx, 0, new Array(argFns.length)), (args) => {
            if (!(args instanceof Signal)) values = args
            return invoke(ctx, args)
          }),
          finish,
        )
        if (!(r instanceof Promise)) {
          done(r, false)
          return r
        }
        return r.then(
          (v) => {
            done(v, false)
            return v
          },
          (e) => {
            done(undefined, true, e)
            throw e
          },
        )
      } catch (e) {
        done(undefined, true, e)
        throw e
      }
    }

    const body: Compiled = (ctx) => {
      ctx.step(span)
      if (ctx.frames >= callLimits.frames)
        throw new DefeatError(
          `Calls are nested more than ${callLimits.frames} deep (too deep a recursion)`,
          span,
          source,
        )
      ctx.frames++
      try {
        const trace = ctx.env.trace
        if (trace) return traced(ctx, trace, ctx.env.traceRun as TraceRun)
        return then(
          then(evalAll(argFns, ctx, 0, new Array(argFns.length)), (args) => invoke(ctx, args)),
          finish,
        )
      } finally {
        ctx.frames--
      }
    }
    if (!silent) return body

    const stop = (e: unknown) => {
      if (e instanceof DefeatError && e.code !== "limit") return new Signal("stop")
      throw e
    }
    return (ctx) => {
      try {
        const r = body(ctx)
        return r instanceof Promise ? r.catch(stop) : r
      } catch (e) {
        return stop(e)
      }
    }
  }

  private arg(spec: Arg, parts: Part[] | undefined, call: Call, index: number): ArgFn {
    if (parts === undefined || (parts.length === 0 && spec.isOptional)) return () => undefined
    if (spec.kind === "source") {
      const first = parts[0]
      const last = parts.at(-1)
      const text = first && last ? this.source.slice(first.span.start, last.span.end) : ""
      return () => text
    }
    if (spec.kind === "lazy") {
      const code = this.parts(parts)
      return (ctx) => (forked?: Ctx) => code(forked instanceof Ctx ? forked : ctx)
    }
    if (spec.kind === "expr" || spec.kind === "lazyExpr") {
      const code = this.expr(parseExpr(parts, this.source))
      const evaluate = (ctx: Ctx) => then(code(ctx), (v) => (v instanceof Signal ? v : truthy(v)))
      return spec.kind === "expr" ? evaluate : (ctx) => (forked?: Ctx) => evaluate(forked instanceof Ctx ? forked : ctx)
    }
    const only = parts[0]
    if (spec.kind === "any" && parts.length === 1 && only?.kind === "text") {
      const value = canonical(only.value)
      return () => value
    }
    const code = this.parts(parts)
    return (ctx) => then(code(ctx), (v) => (v instanceof Signal ? v : this.coerce(spec, v, call, index)))
  }

  private coerce(spec: Arg, v: Value, call: Call, index: number): Value {
    const kind = spec.kind
    if (kind === "any") return v
    if (kind === "enum") {
      const found = matchEnum(spec.values ?? [], stringify(v))
      if (found !== undefined) return found
      throw new DefeatError(
        `${call.name} expects one of ${(spec.values ?? []).join(", ")} for argument ${index + 1}, got "${stringify(v)}"`,
        call.span,
        this.source,
      )
    }
    if (kind === "string") return stringify(v)
    if (kind === "array") {
      if (Array.isArray(v)) return v
      if (typeof v === "string" && v.startsWith("[")) {
        try {
          const parsed: unknown = JSON.parse(v)
          if (Array.isArray(parsed)) return parsed
        } catch {}
      }
    }
    if (kind === "number") {
      if (typeof v === "number") return v
      const s = stringify(v)
      const n = Number(s)
      if (s.trim() !== "" && !Number.isNaN(n)) return n
    } else if (kind === "bool") {
      if (typeof v === "boolean") return v
      if (v === "true" || v === "false") return v === "true"
    }
    throw new DefeatError(
      `${call.name} expects a ${kind} for argument ${index + 1}, got "${stringify(v)}"`,
      call.span,
      this.source,
    )
  }

  private expr(e: Expr): Compiled {
    if (e.kind === "operand") {
      const only = e.parts[0]
      if (e.parts.length === 1 && only?.kind === "text") {
        const v = e.quoted ? only.value : literal(only.value)
        return () => v
      }
      const code = this.parts(e.parts)
      if (!e.quoted) return code
      return (ctx) => then(code(ctx), (v) => (v instanceof Signal ? v : stringify(v)))
    }
    if (e.kind === "unary") {
      const operand = this.expr(e.operand)
      return (ctx) => then(operand(ctx), (v) => (v instanceof Signal ? v : !truthy(v)))
    }

    const left = this.expr(e.left)
    const right = this.expr(e.right)
    const asBool = (v: Result) => (v instanceof Signal ? v : truthy(v))
    if (e.op === "&&")
      return (ctx) => then(left(ctx), (l) => (l instanceof Signal || !truthy(l) ? asBool(l) : then(right(ctx), asBool)))
    if (e.op === "||")
      return (ctx) => then(left(ctx), (l) => (l instanceof Signal || truthy(l) ? asBool(l) : then(right(ctx), asBool)))

    const op = e.op
    return (ctx) =>
      then(left(ctx), (l) => {
        if (l instanceof Signal) return l
        return then(right(ctx), (r) => (r instanceof Signal ? r : compare(op, l, r)))
      })
  }
}

function literal(text: string): Value {
  if (text === "true") return true
  if (text === "false") return false
  if (text === "null") return null
  const n = numeric(text)
  if (n === undefined || (Number.isInteger(n) && !Number.isSafeInteger(n))) return text
  return n
}

function canonical(text: string): Value {
  if (text === "true") return true
  if (text === "false") return false
  const n = Number(text)
  return text !== "" && String(n) === text ? n : text
}

function compare(op: string, a: Value, b: Value): boolean {
  switch (op) {
    case "==":
      return looseEquals(a, b)
    case "!=":
      return !looseEquals(a, b)
    case "<":
      return Number(a) < Number(b)
    case "<=":
      return Number(a) <= Number(b)
    case ">":
      return Number(a) > Number(b)
    default:
      return Number(a) >= Number(b)
  }
}

function sizeCheck(name: string, v: Value, span: Span, source: string): void {
  if (typeof v === "string" ? v.length > MAX_STRING : Array.isArray(v) && v.length > MAX_ARRAY)
    throw new DefeatError(`${name}: result of ${(v as string | Value[]).length} is over the size limit`, span, source)
}

const joined = (acc: string, more: string): string => {
  if (acc.length + more.length > MAX_STRING) throw new DefeatError(`Text is over the limit of ${MAX_STRING} characters`)
  return acc + more
}

function concat(fns: Compiled[], ctx: Ctx, i: number, acc: string): MaybePromise<Result> {
  for (; i < fns.length; i++) {
    const v = (fns[i] as Compiled)(ctx)
    if (v instanceof Promise) {
      const next = i + 1
      return v.then((r) => (r instanceof Signal ? r : concat(fns, ctx, next, joined(acc, stringify(r)))))
    }
    if (v instanceof Signal) return v
    acc = joined(acc, stringify(v))
  }
  return acc
}

function evalAll(fns: ArgFn[], ctx: Ctx, i: number, out: unknown[]): MaybePromise<unknown[] | Signal> {
  for (; i < fns.length; i++) {
    const v = (fns[i] as ArgFn)(ctx)
    if (v instanceof Promise) {
      const at = i
      return v.then((r) => {
        if (r instanceof Signal) return r
        out[at] = r
        return evalAll(fns, ctx, at + 1, out)
      })
    }
    if (v instanceof Signal) return v
    out[i] = v
  }
  return out
}
