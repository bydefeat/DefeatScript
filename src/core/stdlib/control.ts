import { arg, defineFunction, defineModule, type Lazy, type LazyExpr } from "@/core/define"
import { type Ctx, type MaybePromise, type Result, repeat, Signal, then } from "@/core/runtime/run"
import { stringify, type Value } from "@/core/runtime/value"
import { sized } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

const restoring = (body: () => MaybePromise<Result>, restore: () => void): MaybePromise<Result> => {
  try {
    const r = body()
    if (r instanceof Promise) return r.finally(restore)
    restore()
    return r
  } catch (e) {
    restore()
    throw e
  }
}

const iterate = (
  ctx: Ctx,
  next: (i: number) => MaybePromise<boolean | Signal>,
  body: () => MaybePromise<Result>,
  setup: (i: number) => void,
): MaybePromise<Result> => {
  let out = ""
  let signal: Signal | undefined
  const outer = ctx.scope
  return then(
    repeat((i) =>
      then(next(i), (more) => {
        if (more instanceof Signal) signal = more
        if (more !== true) return false
        ctx.step()
        ctx.scope = outer.child()
        setup(i)
        return then(body(), (r) => {
          ctx.scope = outer
          if (!(r instanceof Signal)) {
            out += stringify(r)
            return true
          }
          if (r.type === "break") return false
          if (r.type === "continue") return true
          signal = r
          return false
        })
      }),
    ),
    () => signal ?? out,
  )
}

const errors = new WeakMap<Ctx, string>()

const catchError = (
  ctx: Ctx,
  attempt: () => MaybePromise<Result>,
  onError: (e: DefeatError) => MaybePromise<Result>,
) => {
  const scope = ctx.scope
  const depth = ctx.depth
  const recover = (e: unknown) => {
    if (!(e instanceof DefeatError)) throw e
    ctx.scope = scope
    ctx.depth = depth
    const prev = errors.get(ctx)
    errors.set(ctx, e.message)
    return restoring(
      () => onError(e),
      () => (prev === undefined ? errors.delete(ctx) : errors.set(ctx, prev)),
    )
  }
  try {
    const r = attempt()
    return r instanceof Promise ? r.catch(recover) : r
  } catch (e) {
    return recover(e)
  }
}

const swap = <T extends object>(map: WeakMap<Ctx, T>, ctx: Ctx, value: T | undefined) => {
  const prev = map.get(ctx)
  if (value) map.set(ctx, value)
  else map.delete(ctx)
  return () => (prev ? map.set(ctx, prev) : map.delete(ctx))
}

const chains = new WeakMap<Ctx, { done: boolean }>()

const branch = (ctx: Ctx, code: Lazy | undefined): MaybePromise<Result> =>
  code ? restoring(code, swap(chains, ctx, undefined)) : ""

const decide = (ctx: Ctx, condition: LazyExpr | undefined, yes: Lazy, no?: Lazy): MaybePromise<Result> => {
  const chain = chains.get(ctx)
  if (chain?.done) return ""
  return then(condition ? condition() : false, (c) => {
    if (c instanceof Signal) return c
    if (chain && (c || no)) chain.done = true
    return branch(ctx, c ? yes : no)
  })
}

const trimmed = (r: Result): Result => (typeof r === "string" ? r.trim() : r)

const switches = new WeakMap<Ctx, { value: string; done: boolean; fallback?: Lazy }>()

const callLocal = (ctx: Ctx, name: string, values: readonly Value[], strict: boolean): MaybePromise<Result> => {
  const fn = ctx.functions.get(name)
  if (!fn) throw new DefeatError(`Function "${name}" is not defined, define it with $localFunction first`)
  if (strict && values.length < fn.params.length)
    throw new DefeatError(`Local function ${name} needs ${fn.params.length} argument(s), got ${values.length}`)
  if (ctx.depth >= ctx.limits.maxDepth) throw new DefeatError(`Call depth limit of ${ctx.limits.maxDepth} exceeded`)
  const outer = ctx.scope
  ctx.scope = fn.scope.child()
  // parameters belong to the call, even when the defining scope has a variable of the same name
  for (const [i, p] of fn.params.entries()) ctx.scope.local(p, values[i] ?? null)
  ctx.depth++
  const restore = () => {
    ctx.scope = outer
    ctx.depth--
  }
  // an error must not leave the caller in the function's scope: a $try around the call goes on there
  let r: MaybePromise<Result>
  try {
    r = fn.body(ctx)
  } catch (e) {
    restore()
    throw e
  }
  if (r instanceof Promise)
    r = r.catch((e) => {
      restore()
      throw e
    })
  return then(r, (r): Result => {
    restore()
    if (!(r instanceof Signal)) return r
    if (r.type === "return") return r.value
    return r.type === "stop" ? r : ""
  })
}

const define = (name: string) =>
  defineFunction({
    name,
    args: [arg.string(), arg.lazy(), arg.string().rest().optional()],
    run: (ctx, fn, body, params) => {
      ctx.functions.set(fn, { params, body, scope: ctx.scope })
    },
  })

const call = (name: string, strict: boolean) =>
  defineFunction({
    name,
    args: [arg.string(), arg.any().rest().optional()],
    run: (ctx, fn, values) => callLocal(ctx, fn, values, strict),
  })

const extras = (ctx: Ctx) => (ctx.data.extras ?? null) as Value

const bar = (
  current: number,
  max: number,
  len: number,
  fill: string,
  empty: string,
  round: boolean,
  ends: string[],
) => {
  const [fillStart = "", fillEnd = "", emptyStart = "", emptyEnd = ""] = ends
  // the whole bar is built in one step: its size counts, not only its length in cells
  sized("$bar", len * Math.max(fill.length, empty.length, 1))
  // a max of 0 or less is full as soon as there is anything, instead of 0/0
  const ratio = max > 0 ? Math.min(Math.max(current, 0), max) / max : current > 0 ? 1 : 0
  let full = Math[round ? "round" : "trunc"](ratio * len)
  let rest = len - full
  let start = ""
  let end = ""
  if (len > 1) {
    if (full > 0) start = fillStart
    else if (rest > 0) start = emptyStart
    end = rest > 0 ? emptyEnd : fillEnd
    if (full > 0 && rest > 0) {
      full -= start ? 1 : 0
      rest -= end ? 1 : 0
    } else if (full > 0) full -= (start ? 1 : 0) + (end ? 1 : 0)
    else rest -= (start ? 1 : 0) + (end ? 1 : 0)
  }
  return start + fill.repeat(Math.max(full, 0)) + empty.repeat(Math.max(rest, 0)) + end
}

export default defineModule({
  name: "control",
  functions: [
    defineFunction({
      name: "$if",
      args: [arg.lazyExpr().optional(), arg.lazy(), arg.lazy().optional()],
      run: (ctx, condition, yes, no) => decide(ctx, condition, yes, no),
    }),
    defineFunction({
      name: "$elseIf",
      args: [arg.lazyExpr().optional(), arg.lazy()],
      run: (ctx, condition, yes) => decide(ctx, condition, yes),
    }),
    defineFunction({
      name: "$else",
      args: [arg.lazy()],
      run: (ctx, code) => {
        const chain = chains.get(ctx)
        if (chain?.done) return ""
        if (chain) chain.done = true
        return branch(ctx, code)
      },
    }),
    defineFunction({
      name: "$ifx",
      args: [arg.lazy()],
      run: (ctx, block) => then(restoring(block, swap(chains, ctx, { done: false })), trimmed),
    }),
    defineFunction({
      name: "$switch",
      args: [arg.string(), arg.lazy()],
      run: (ctx, value, cases) => {
        const state: { value: string; done: boolean; fallback?: Lazy } = { value, done: false }
        return then(restoring(cases, swap(switches, ctx, state)), (r) =>
          r instanceof Signal || state.done || !state.fallback ? trimmed(r) : then(state.fallback(), trimmed),
        )
      },
    }),
    defineFunction({
      name: "$case",
      args: [arg.string(), arg.lazy()],
      run: (ctx, value, code) => {
        const state = switches.get(ctx)
        if (!state) return code()
        if (state.done) return ""
        if (value === "default") {
          state.fallback = code
          return ""
        }
        if (value !== state.value) return ""
        state.done = true
        return restoring(code, swap(switches, ctx, undefined))
      },
    }),
    defineFunction({
      name: "$default",
      args: [arg.string(), arg.string()],
      run: (_ctx, left, right) => left || right,
    }),
    defineFunction({
      name: "$scope",
      args: [arg.lazy(), arg.bool().optional()],
      run: (ctx, code, sync) => {
        if (sync) return code()
        const outer = ctx.scope
        const functions = new Map(ctx.functions)
        ctx.scope = outer.snapshot()
        return restoring(code, () => {
          ctx.scope = outer
          ctx.functions.clear()
          for (const [k, v] of functions) ctx.functions.set(k, v)
        })
      },
    }),
    defineFunction({ name: "$c", ignoreArgs: true, args: [arg.string().rest()], run: () => "" }),
    defineFunction({
      name: "$escapeCode",
      ignoreArgs: true,
      args: [arg.string()],
      run: (_ctx, raw?: string) => (raw ? raw.slice(raw.indexOf("[") + 1, raw.lastIndexOf("]")) : ""),
    }),
    defineFunction({
      name: "$loop",
      args: [arg.number(), arg.lazy(), arg.string().optional(), arg.bool().optional()],
      run: (ctx, times, body, name, asc) => {
        const up = asc || times === -1
        return iterate(
          ctx,
          (i) => times === -1 || i < times,
          body,
          (i) => name && ctx.scope.set(name, up ? i + 1 : times - i),
        )
      },
    }),
    defineFunction({
      name: "$while",
      args: [arg.lazyExpr(), arg.lazy()],
      run: (ctx, condition, body) =>
        iterate(
          ctx,
          () => condition(),
          body,
          () => {},
        ),
    }),
    defineFunction({ name: "$break", run: () => new Signal("break") }),
    defineFunction({ name: "$continue", run: () => new Signal("continue") }),
    defineFunction({ name: "$stop", run: () => new Signal("stop") }),
    defineFunction({
      name: "$return",
      brackets: false,
      args: [arg.any().optional()],
      run: (_ctx, value) => new Signal("return", value ?? ""),
    }),
    defineFunction({ name: "$error", run: (ctx) => errors.get(ctx) ?? extras(ctx) }),
    defineFunction({ name: "$debug", run: (ctx) => extras(ctx) }),
    defineFunction({
      name: "$disableConsoleErrors",
      run: (ctx) => {
        ctx.data.disableConsoleErrors = true
      },
    }),
    defineFunction({
      name: "$enableConsoleErrors",
      run: (ctx) => {
        ctx.data.disableConsoleErrors = false
      },
    }),
    defineFunction({ name: "$djsVersion", run: () => "10" }),
    defineFunction({
      name: "$try",
      args: [arg.lazy(), arg.lazy().optional(), arg.string().optional()],
      run: (ctx, attempt, onError, name) =>
        catchError(ctx, attempt, (e) => {
          if (name) ctx.scope.set(name, e.message)
          return onError?.() ?? ""
        }),
    }),
    defineFunction({
      name: "$async",
      args: [arg.lazy()],
      run: (ctx, body) => {
        // counted until it ends: a loop of $async around a long $wait would otherwise pile up contexts
        const release = ctx.resources.hold("$async")
        const forked = ctx.fork({ shareSteps: true })
        Promise.resolve()
          .then(() => body(forked))
          .catch((e) => ctx.onError?.(e))
          .finally(release)
        return ""
      },
    }),
    define("$fn"),
    define("$localFunction"),
    call("$call", false),
    call("$callLocalFunction", true),
    defineFunction({
      name: "$bar",
      args: [
        arg.number(),
        arg.number(),
        arg.number().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
      ],
      run: (_ctx, current, max, len, fill, empty, trunc, ...ends) =>
        bar(
          current,
          max,
          sized("$bar", len ?? 10),
          fill ?? "█",
          empty ?? "▒",
          !trunc,
          ends.map((e) => e ?? ""),
        ),
    }),
    defineFunction({
      name: "$advancedBar",
      args: [arg.number(), arg.number(), arg.number().optional(), arg.string().rest()],
      run: (_ctx, current, max, len, values) => {
        const count = sized("$advancedBar", len || 10)
        const portion = max / count
        let out = ""
        for (let i = 0; i < count; i++, current -= portion) {
          const diff = Math.max(current, 0) / portion
          out += values.find((_, j) => diff <= (j + 1) / values.length) ?? values.at(-1) ?? ""
        }
        return out
      },
    }),
  ],
})
