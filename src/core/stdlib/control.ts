import { arg, defineFunction, defineModule } from "@/core/define"
import { type Ctx, type MaybePromise, type Result, repeat, Signal, then } from "@/core/runtime/run"
import { stringify } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

const iterate = (
  ctx: Ctx,
  next: (i: number) => MaybePromise<boolean>,
  body: () => MaybePromise<Result>,
  setup: (i: number) => void,
): MaybePromise<Result> => {
  let out = ""
  let signal: Signal | undefined
  const outer = ctx.scope
  return then(
    repeat((i) =>
      then(next(i), (more) => {
        if (!more) return false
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
    return onError(e)
  }
  try {
    const r = attempt()
    return r instanceof Promise ? r.catch(recover) : r
  } catch (e) {
    return recover(e)
  }
}

export default defineModule({
  name: "control",
  functions: [
    defineFunction({
      name: "$if",
      args: [arg.expr(), arg.lazy(), arg.lazy().optional()],
      run: (_ctx, condition, yes, no) => (condition ? yes() : (no?.() ?? "")),
    }),
    defineFunction({ name: "$c", ignoreArgs: true, run: () => "" }),
    defineFunction({
      name: "$loop",
      args: [arg.number(), arg.lazy(), arg.string().optional()],
      run: (ctx, times, body, name) =>
        iterate(
          ctx,
          (i) => i < times,
          body,
          (i) => name && ctx.scope.set(name, i + 1),
        ),
    }),
    defineFunction({
      name: "$while",
      args: [arg.lazyExpr(), arg.lazy()],
      run: (ctx, condition, body) =>
        iterate(
          ctx,
          () => then(condition(), (c) => c === true),
          body,
          () => {},
        ),
    }),
    defineFunction({ name: "$break", run: () => new Signal("break") }),
    defineFunction({ name: "$continue", run: () => new Signal("continue") }),
    defineFunction({ name: "$stop", run: () => new Signal("stop") }),
    defineFunction({
      name: "$return",
      args: [arg.any().optional()],
      run: (_ctx, value) => new Signal("return", value ?? null),
    }),
    defineFunction({
      name: "$error",
      args: [arg.string()],
      run: (_ctx, message) => {
        throw new DefeatError(message)
      },
    }),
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
      run: (_ctx, body) => {
        Promise.resolve()
          .then(body)
          .catch(() => {})
        return ""
      },
    }),
    defineFunction({
      name: "$fn",
      args: [arg.string(), arg.lazy(), arg.string().rest().optional()],
      run: (ctx, name, body, params) => {
        ctx.functions.set(name, { params, body, scope: ctx.scope })
      },
    }),
    defineFunction({
      name: "$call",
      args: [arg.string(), arg.any().rest().optional()],
      run: (ctx, name, values) => {
        const fn = ctx.functions.get(name)
        if (!fn) throw new DefeatError(`Function "${name}" is not defined, define it with $fn first`)
        if (ctx.depth >= ctx.limits.maxDepth)
          throw new DefeatError(`Call depth limit of ${ctx.limits.maxDepth} exceeded`)
        const outer = ctx.scope
        ctx.scope = fn.scope.child()
        for (const [i, p] of fn.params.entries()) ctx.scope.set(p, values[i] ?? null)
        ctx.depth++
        return then(fn.body(), (r): Result => {
          ctx.scope = outer
          ctx.depth--
          if (!(r instanceof Signal)) return r
          if (r.type === "return") return r.value
          return r.type === "stop" ? r : ""
        })
      },
    }),
  ],
})
