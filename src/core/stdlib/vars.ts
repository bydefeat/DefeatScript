import { arg, defineFunction, defineModule } from "@/core/define"
import type { Value } from "@/core/runtime/value"

const letOp = (name: string, op: (a: number, b: number) => number) =>
  defineFunction({
    name,
    args: [arg.string(), arg.number()],
    run: (ctx, key, value) => ctx.scope.set(key, op(Number(ctx.scope.get(key) ?? 0), value)),
  })

export default defineModule({
  name: "vars",
  functions: [
    defineFunction({
      name: "$let",
      args: [arg.string(), arg.any()],
      run: (ctx, name, value) => ctx.scope.set(name, value),
    }),
    defineFunction({
      name: "$get",
      args: [arg.string()],
      run: (ctx, name) => ctx.scope.get(name) ?? null,
    }),
    defineFunction({ name: "$has", args: [arg.string()], run: (ctx, name) => ctx.scope.has(name) }),
    defineFunction({ name: "$delete", args: [arg.string()], run: (ctx, name) => ctx.scope.delete(name) }),
    letOp("$letSum", (a, b) => a + b),
    letOp("$letSub", (a, b) => a - b),
    letOp("$letMulti", (a, b) => a * b),
    letOp("$letDivide", (a, b) => a / b),
    defineFunction({
      name: "$env",
      args: [arg.string().rest()],
      run: (ctx, [name = "", ...path]) => {
        let v: Value | undefined = ctx.scope.get(name)
        for (const key of path) {
          if (v === null || typeof v !== "object" || !Object.hasOwn(v, key)) return null
          v = (v as Record<string, Value>)[key]
        }
        return v ?? null
      },
    }),
    defineFunction({
      name: "$typeof",
      args: [arg.string()],
      run: (_ctx, v) => {
        if (v === "undefined") return "undefined"
        if (v === "true" || v === "false") return "boolean"
        if (/^-?\d+n$/.test(v)) return "bigint"
        if (v === "NaN" || (v.trim() !== "" && !Number.isNaN(Number(v)))) return "number"
        try {
          JSON.parse(v)
          return "object"
        } catch {
          return "string"
        }
      },
    }),
  ],
})
