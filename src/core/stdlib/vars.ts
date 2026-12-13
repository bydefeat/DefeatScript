import { arg, defineFunction, defineModule } from "@/core/define"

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
    defineFunction({
      name: "$delete",
      args: [arg.string()],
      run: (ctx, name) => {
        ctx.scope.delete(name)
      },
    }),
    defineFunction({
      name: "$typeof",
      args: [arg.any()],
      run: (_ctx, v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v),
    }),
  ],
})
