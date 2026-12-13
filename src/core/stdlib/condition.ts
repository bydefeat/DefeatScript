import { arg, defineFunction, defineModule, type LazyExpr } from "@/core/define"
import { type MaybePromise, repeat, Signal, then } from "@/core/runtime/run"

const until = (conditions: LazyExpr[], stopOn: boolean): MaybePromise<boolean | Signal> => {
  let result: boolean | Signal = !stopOn
  return then(
    repeat((i) => {
      const condition = conditions[i]
      if (!condition) return false
      return then(condition(), (r) => {
        if (r instanceof Signal || r === stopOn) result = r
        return result === !stopOn
      })
    }),
    () => result,
  )
}

export default defineModule({
  name: "condition",
  functions: [
    defineFunction({ name: "$and", args: [arg.lazyExpr().rest()], run: (_ctx, c) => until(c, false) }),
    defineFunction({ name: "$or", args: [arg.lazyExpr().rest()], run: (_ctx, c) => until(c, true) }),
    defineFunction({ name: "$checkCondition", args: [arg.expr()], run: (_ctx, c) => c }),
    defineFunction({
      name: "$isBoolean",
      args: [arg.string()],
      run: (_ctx, v) => v === "true" || v === "false",
    }),
    defineFunction({
      name: "$isValidHex",
      args: [arg.string()],
      run: (_ctx, hex) => {
        const n = parseInt(hex.replace(/^#/, ""), 16)
        return n >= 0 && n <= 0xffffff
      },
    }),
    defineFunction({
      name: "$isValidLink",
      args: [arg.string()],
      run: (_ctx, link) => /(?:https?:\/\/|www\.)[a-z\d][\w-]*\.\S{2,}/i.test(link),
    }),
  ],
})
