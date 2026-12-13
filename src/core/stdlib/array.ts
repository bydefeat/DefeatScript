import { arg, defineFunction, defineModule, type LazyExpr } from "@/core/define"
import { type Ctx, type MaybePromise, type Result, repeat, Signal, then } from "@/core/runtime/run"
import { looseEquals, stringify, type Value } from "@/core/runtime/value"

const eachItem = <T>(
  ctx: Ctx,
  items: readonly Value[],
  name: string,
  visit: (item: Value, i: number) => MaybePromise<T | Signal>,
  collect: (value: T, item: Value) => void,
): MaybePromise<Signal | undefined> => {
  const outer = ctx.scope
  let signal: Signal | undefined
  return then(
    repeat((i) => {
      if (i >= items.length) return false
      const item = items[i] as Value
      ctx.scope = outer.child()
      ctx.scope.set(name, item)
      return then(visit(item, i), (r) => {
        ctx.scope = outer
        if (r instanceof Signal) {
          if (r.type === "continue") return true
          if (r.type !== "break") signal = r
          return false
        }
        collect(r, item)
        return true
      })
    }),
    () => signal,
  )
}

const compare = (a: Value, b: Value) =>
  typeof a === "number" && typeof b === "number" ? a - b : stringify(a).localeCompare(stringify(b))

export default defineModule({
  name: "array",
  functions: [
    defineFunction({ name: "$array", args: [arg.any().rest().optional()], run: (_ctx, values) => values }),
    defineFunction({ name: "$arrayLength", args: [arg.array()], run: (_ctx, a) => a.length }),
    defineFunction({
      name: "$arrayAt",
      args: [arg.array(), arg.number()],
      run: (_ctx, a, i) => a.at(i) ?? null,
    }),
    defineFunction({
      name: "$arrayJoin",
      args: [arg.array(), arg.string().optional()],
      run: (_ctx, a, separator = ", ") => a.map(stringify).join(separator),
    }),
    defineFunction({
      name: "$arrayIncludes",
      args: [arg.array(), arg.any()],
      run: (_ctx, a, v) => a.some((x) => looseEquals(x, v)),
    }),
    defineFunction({
      name: "$arrayIndexOf",
      args: [arg.array(), arg.any()],
      run: (_ctx, a, v) => a.findIndex((x) => looseEquals(x, v)),
    }),
    defineFunction({
      name: "$arrayPush",
      args: [arg.array(), arg.any().rest()],
      run: (_ctx, a, values) => [...a, ...values],
    }),
    defineFunction({
      name: "$arrayConcat",
      args: [arg.array().rest()],
      run: (_ctx, arrays) => arrays.flat(),
    }),
    defineFunction({
      name: "$arraySlice",
      args: [arg.array(), arg.number(), arg.number().optional()],
      run: (_ctx, a, start, end) => a.slice(start, end),
    }),
    defineFunction({ name: "$arrayReverse", args: [arg.array()], run: (_ctx, a) => a.toReversed() }),
    defineFunction({ name: "$arraySort", args: [arg.array()], run: (_ctx, a) => a.toSorted(compare) }),
    defineFunction({
      name: "$arrayUnique",
      args: [arg.array()],
      run: (_ctx, a) => a.filter((x, i) => a.findIndex((y) => looseEquals(x, y)) === i),
    }),
    defineFunction({
      name: "$arrayRandomValue",
      args: [arg.array()],
      run: (_ctx, a) => a[Math.floor(Math.random() * a.length)] ?? null,
    }),
    defineFunction({
      name: "$arrayMap",
      args: [arg.array(), arg.string(), arg.lazy()],
      run: (ctx, a, name, body) => {
        const out: Value[] = []
        return then(
          eachItem<Result>(ctx, a, name, body, (v) => out.push(v as Value)),
          (signal) => signal ?? out,
        )
      },
    }),
    defineFunction({
      name: "$arrayFilter",
      args: [arg.array(), arg.string(), arg.lazyExpr()],
      run: (ctx, a, name, condition: LazyExpr) => {
        const out: Value[] = []
        return then(
          eachItem<boolean>(ctx, a, name, condition, (keep, item) => keep && out.push(item)),
          (signal) => signal ?? out,
        )
      },
    }),
  ],
})
