import { arg, defineFunction, defineModule, type Lazy, type LazyExpr } from "@/core/define"
import { type Ctx, type MaybePromise, type Result, repeat, Signal, then } from "@/core/runtime/run"
import { joinBounded, looseMatcher, stringify, uniqueItems, type Value } from "@/core/runtime/value"
import { parseJSON } from "@/core/stdlib/json"
import { capped, MAX_ARRAY, sized } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

const SPLITS = "splits"
const segmenter = new Intl.Segmenter()

const list = (ctx: Ctx, name: string): readonly Value[] | undefined => {
  const v = ctx.scope.get(name)
  return Array.isArray(v) ? v : undefined
}

const edit = (ctx: Ctx, name: string, fn: (a: Value[]) => Value | undefined | void): Value | undefined | void => {
  const a = list(ctx, name)
  if (!a) return
  const copy = [...a]
  const r = fn(copy)
  // a variable is checked like a returned array: one too long is never stored, so it cannot keep growing
  ctx.scope.set(name, capped(`Array "${name}"`, copy))
  return r
}

const output = (ctx: Ctx, other: string | undefined, a: Value[]) => {
  if (!other) return a
  ctx.scope.set(other, capped(`Array "${other}"`, a))
}

/** text.split(sep) for a variable, refused past MAX_ARRAY parts before more than that are made */
const splitCapped = (name: string, text: string, sep: string): string[] => {
  const parts = text.split(sep, MAX_ARRAY + 1)
  if (parts.length > MAX_ARRAY) throw new DefeatError(`${name}: the text splits into over ${MAX_ARRAY} parts`)
  return parts
}

/** Index of the first (or last) item looseEquals to v, comparing at most MAX_STRING characters of item text in all */
const indexOf = (ctx: Ctx, name: string, v: Value, last: boolean) => {
  const a = list(ctx, name)
  if (!a) return -1
  const matches = looseMatcher(v)
  return last ? a.findLastIndex(matches) : a.findIndex(matches)
}

const returned = (body: Lazy) => () => then(body(), (r) => (r instanceof Signal && r.type === "return" ? r.value : r))

const walk = <T>(
  ctx: Ctx,
  name: string,
  element: string,
  body: () => MaybePromise<T | Signal>,
  visit: (r: T, item: Value, i: number) => boolean | undefined,
  backwards = false,
): MaybePromise<Signal | undefined> => {
  const items = list(ctx, name) ?? []
  let signal: Signal | undefined
  return then(
    repeat((n) => {
      if (n >= items.length) return false
      const i = backwards ? items.length - 1 - n : n
      const item = items[i] as Value
      ctx.step()
      ctx.scope.set(element, item)
      return then(body(), (r) => {
        if (!(r instanceof Signal)) return !visit(r, item, i)
        if (r.type === "continue") return true
        if (r.type !== "break") signal = r
        return false
      })
    }),
    () => signal,
  )
}

const find = (name: string, backwards: boolean, pick: (item: Value, i: number) => Value, none?: Value, want = true) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.lazyExpr()],
    run: (ctx, array, element, condition: LazyExpr) => {
      let found = none
      return then(
        walk(
          ctx,
          array,
          element,
          condition,
          (ok, item, i) => {
            if (ok !== want) return false
            found = pick(item, i)
            return true
          },
          backwards,
        ),
        (signal) => signal ?? found,
      )
    },
  })

const sortWith = (
  items: readonly Value[],
  compare: (a: Value, b: Value) => MaybePromise<number | Signal>,
): MaybePromise<Value[] | Signal> => {
  const out: Value[] = []
  let signal: Signal | undefined
  return then(
    repeat((i) => {
      if (i >= items.length) return false
      const item = items[i] as Value
      const place = (lo: number, hi: number): MaybePromise<boolean> => {
        if (lo >= hi) {
          out.splice(lo, 0, item)
          return true
        }
        const mid = (lo + hi) >> 1
        return then(compare(item, out[mid] as Value), (r) => {
          if (r instanceof Signal) {
            signal = r
            return false
          }
          return r < 0 ? place(lo, mid) : place(mid + 1, hi)
        })
      }
      return place(0, out.length)
    }),
    () => signal ?? out,
  )
}

const shuffle = (a: Value[]) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j] as Value, a[i] as Value]
  }
}

export default defineModule({
  name: "array",
  functions: [
    defineFunction({ name: "$array", args: [arg.any().rest().optional()], run: (_ctx, values) => values }),
    defineFunction({ name: "$isArray", args: [arg.any()], run: (_ctx, v) => Array.isArray(parseJSON(v)) }),
    defineFunction({
      name: "$arrayCreate",
      args: [arg.string(), arg.number().optional()],
      run: (ctx, name, length) =>
        ctx.scope.set(
          name,
          Array.from({ length: sized("$arrayCreate", length || 0, MAX_ARRAY) }, () => null),
        ),
    }),
    defineFunction({
      name: "$arrayLoad",
      args: [arg.string(), arg.string().optional(), arg.string().rest().optional()],
      run: (ctx, name, sep, values) =>
        ctx.scope.set(name, sep === undefined ? [] : splitCapped("$arrayLoad", values.join(";"), sep)),
    }),
    defineFunction({
      name: "$arrayUnload",
      args: [arg.string()],
      run: (ctx, name) => {
        ctx.scope.delete(name)
      },
    }),
    defineFunction({
      name: "$arrayClear",
      args: [arg.string()],
      run: (ctx, name) => {
        edit(ctx, name, (a) => {
          a.length = 0
          return undefined
        })
      },
    }),
    defineFunction({ name: "$arrayLength", args: [arg.string()], run: (ctx, name) => list(ctx, name)?.length ?? 0 }),
    defineFunction({
      name: "$arrayAt",
      args: [arg.string(), arg.number()],
      run: (ctx, name, i) => list(ctx, name)?.at(i),
    }),
    defineFunction({
      name: "$arrayJoin",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, name, sep = ", ") => {
        const a = list(ctx, name)
        return a && joinBounded(a, sep)
      },
    }),
    defineFunction({
      name: "$arrayIncludes",
      args: [arg.string(), arg.any()],
      run: (ctx, name, v) => indexOf(ctx, name, v, false) !== -1,
    }),
    defineFunction({
      name: "$arrayIndexOf",
      args: [arg.string(), arg.any()],
      run: (ctx, name, v) => indexOf(ctx, name, v, false),
    }),
    defineFunction({
      name: "$arrayLastIndexOf",
      args: [arg.string(), arg.any()],
      run: (ctx, name, v) => indexOf(ctx, name, v, true),
    }),
    defineFunction({
      name: "$arrayRandomIndex",
      args: [arg.string()],
      run: (ctx, name) => {
        const a = list(ctx, name)
        return a && Math.floor(Math.random() * a.length)
      },
    }),
    defineFunction({
      name: "$arrayRandomValue",
      args: [arg.string()],
      run: (ctx, name) => {
        const a = list(ctx, name)
        return a?.[Math.floor(Math.random() * a.length)]
      },
    }),
    defineFunction({
      name: "$arrayPush",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, name, values) => {
        edit(ctx, name, (a) => void a.push(...values))
      },
    }),
    defineFunction({
      name: "$arrayPushJSON",
      args: [arg.string(), arg.any().rest()],
      run: (ctx, name, values) => {
        edit(ctx, name, (a) => void a.push(...values.map(parseJSON)))
      },
    }),
    defineFunction({
      name: "$arrayUnshift",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, name, values) => {
        edit(ctx, name, (a) => void a.unshift(...values))
      },
    }),
    defineFunction({
      name: "$arrayUnshiftJSON",
      args: [arg.string(), arg.any().rest()],
      run: (ctx, name, values) => {
        edit(ctx, name, (a) => void a.unshift(...values.map(parseJSON)))
      },
    }),
    defineFunction({ name: "$arrayPop", args: [arg.string()], run: (ctx, name) => edit(ctx, name, (a) => a.pop()) }),
    defineFunction({
      name: "$arrayShift",
      args: [arg.string()],
      run: (ctx, name) => edit(ctx, name, (a) => a.shift()),
    }),
    defineFunction({
      name: "$arraySplice",
      args: [arg.string(), arg.number(), arg.number(), arg.string().rest().optional()],
      run: (ctx, name, index, count, elements) => edit(ctx, name, (a) => a.splice(index, count, ...elements)),
    }),
    defineFunction({
      name: "$arrayFill",
      args: [arg.string(), arg.any()],
      run: (ctx, name, v) => {
        edit(ctx, name, (a) => void a.fill(parseJSON(v)))
      },
    }),
    defineFunction({
      name: "$arrayShuffle",
      args: [arg.string()],
      run: (ctx, name) => {
        edit(ctx, name, shuffle)
      },
    }),
    defineFunction({
      name: "$arrayConcat",
      args: [arg.string().optional(), arg.string().rest()],
      run: (ctx, name, names) => {
        const lists = names.map((n) => list(ctx, n) ?? [])
        // counted before anything is copied: concatenating an array with itself doubles it every call
        const total = lists.reduce((sum, a) => sum + a.length, 0)
        if (total > MAX_ARRAY) throw new DefeatError(`$arrayConcat: ${total} items is over the limit of ${MAX_ARRAY}`)
        return output(ctx, name, lists.flat())
      },
    }),
    defineFunction({
      name: "$arraySlice",
      args: [arg.string(), arg.string().optional(), arg.number(), arg.number().optional()],
      run: (ctx, name, other, start, end) => {
        const a = list(ctx, name)
        return a && output(ctx, other, a.slice(start, end))
      },
    }),
    defineFunction({
      name: "$arrayUnique",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, name, other) => {
        const a = list(ctx, name)
        return a && output(ctx, other, uniqueItems(a))
      },
    }),
    defineFunction({
      name: "$arrayReverse",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, name, other) => {
        const a = list(ctx, name)?.toReversed()
        if (!a) return
        ctx.scope.set(name, a)
        return output(ctx, other, a)
      },
    }),
    defineFunction({
      name: "$arraySort",
      args: [arg.string(), arg.string().optional(), arg.enum(["asc", "desc"]).optional()],
      run: (ctx, name, other, order) => {
        const a = list(ctx, name)?.toSorted(
          order ? (x, y) => (order === "asc" ? Number(x) - Number(y) : Number(y) - Number(x)) : undefined,
        )
        if (!a) return
        ctx.scope.set(name, a)
        return output(ctx, other, a)
      },
    }),
    defineFunction({
      name: "$arrayAdvancedSort",
      args: [arg.string(), arg.string(), arg.string(), arg.lazy(), arg.string().optional()],
      run: (ctx, name, first, second, code, other) => {
        const a = list(ctx, name)
        if (!a) return
        const compare = (x: Value, y: Value) => {
          ctx.step()
          ctx.scope.set(first, x)
          ctx.scope.set(second, y)
          return then(returned(code)(), (r) => (r instanceof Signal ? r : Number(stringify(r))))
        }
        return then(sortWith(a, compare), (r) => (r instanceof Signal ? r : output(ctx, other, r)))
      },
    }),
    defineFunction({
      name: "$arrayForEach",
      args: [arg.string(), arg.string(), arg.lazy()],
      run: (ctx, name, element, code) => walk<Result>(ctx, name, element, code, () => undefined),
    }),
    defineFunction({
      name: "$arrayMap",
      args: [arg.string(), arg.string(), arg.lazy(), arg.string().optional()],
      run: (ctx, name, element, code, other) => {
        const out: Value[] = []
        return then(
          walk<Value>(ctx, name, element, returned(code), (v) => void out.push(v)),
          (signal) => signal ?? output(ctx, other, out),
        )
      },
    }),
    defineFunction({
      name: "$arrayFilter",
      args: [arg.string(), arg.string(), arg.lazyExpr(), arg.string().optional()],
      run: (ctx, name, element, condition, other) => {
        const out: Value[] = []
        return then(
          walk<boolean>(ctx, name, element, condition, (ok, item) => void (ok && out.push(item))),
          (signal) => signal ?? output(ctx, other, out),
        )
      },
    }),
    defineFunction({
      name: "$arrayReduce",
      args: [arg.string(), arg.string(), arg.string(), arg.lazy(), arg.number().optional()],
      run: (ctx, name, acc, element, code, initial) => {
        ctx.scope.set(acc, initial ?? null)
        return then(
          walk<Value>(ctx, name, element, returned(code), (v) => void ctx.scope.set(acc, v)),
          (signal) => signal ?? ctx.scope.get(acc),
        )
      },
    }),
    find("$arrayFind", false, (item) => item),
    find("$arrayFindLast", true, (item) => item),
    find("$arrayFindIndex", false, (_item, i) => i, -1),
    find("$arrayFindLastIndex", true, (_item, i) => i, -1),
    find("$arraySome", false, () => true, false),
    find("$arrayEvery", false, () => false, true, false),
    defineFunction({
      name: "$advancedTextSplit",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, s, splits) => {
        let text: string | undefined = s
        for (let i = 0; i < splits.length && text !== undefined; i += 2)
          text = text.split(splits[i] as string)[Number(splits[i + 1])]
        return text
      },
    }),
    defineFunction({
      name: "$textSplit",
      args: [arg.string(), arg.string()],
      run: (ctx, s, sep) => ctx.scope.set(SPLITS, splitCapped("$textSplit", s, sep)),
    }),
    defineFunction({
      name: "$segmentTextSplit",
      args: [arg.string()],
      run: (ctx, s) => {
        const parts: string[] = []
        for (const x of segmenter.segment(s)) {
          if (parts.length >= MAX_ARRAY)
            throw new DefeatError(`$segmentTextSplit: the text splits into over ${MAX_ARRAY} parts`)
          parts.push(x.segment)
        }
        ctx.scope.set(SPLITS, parts)
      },
    }),
    defineFunction({ name: "$splitText", args: [arg.number()], run: (ctx, i) => list(ctx, SPLITS)?.[i] }),
    defineFunction({ name: "$getSplitTextLength", run: (ctx) => list(ctx, SPLITS)?.length }),
    defineFunction({
      name: "$getTextSplitIndex",
      args: [arg.string()],
      run: (ctx, v) => (list(ctx, SPLITS) ? indexOf(ctx, SPLITS, v, false) : undefined),
    }),
    defineFunction({
      name: "$splitTextJoin",
      args: [arg.string()],
      run: (ctx, sep) => {
        const a = list(ctx, SPLITS)
        return a && joinBounded(a, sep)
      },
    }),
  ],
})
