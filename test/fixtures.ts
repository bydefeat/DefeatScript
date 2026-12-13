import { arg, defineFunction, Registry, Signal } from "@/core"

export const calls: string[] = []

export const registry = () =>
  new Registry(
    defineFunction({
      name: "$sum",
      args: [arg.number().rest()],
      run: (_ctx, nums) => nums.reduce((a, b) => a + b, 0),
    }),
    defineFunction({
      name: "$if",
      args: [arg.expr(), arg.lazy(), arg.lazy().optional()],
      run: (_ctx, cond, yes, no) => (cond ? yes() : (no?.() ?? "")),
    }),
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
    defineFunction({
      name: "$loop",
      args: [arg.number(), arg.lazy()],
      run: async (ctx, times, body) => {
        let out = ""
        const outer = ctx.scope
        try {
          for (let i = 0; i < times; i++) {
            ctx.scope = outer.child()
            const r = await body()
            if (r instanceof Signal) {
              if (r.type === "break") break
              if (r.type === "continue") continue
              return r
            }
            out += String(r ?? "")
          }
        } finally {
          ctx.scope = outer
        }
        return out
      },
    }),
    defineFunction({ name: "$break", run: () => new Signal("break") }),
    defineFunction({ name: "$stop", run: () => new Signal("stop") }),
    defineFunction({
      name: "$return",
      args: [arg.any().optional()],
      run: (_ctx, v) => new Signal("return", v ?? null),
    }),
    defineFunction({
      name: "$track",
      args: [arg.string()],
      run: (_ctx, name) => {
        calls.push(name)
        return name
      },
    }),
    defineFunction({
      name: "$wait",
      run: () => new Promise<string>((r) => setTimeout(() => r("waited"), 1)),
    }),
    defineFunction({ name: "$upper", args: [arg.string()], run: (_ctx, s) => s.toUpperCase() }),
    defineFunction({ name: "$flag", args: [arg.bool()], run: (_ctx, b) => (b ? "on" : "off") }),
    defineFunction({ name: "$user", run: () => ({ name: "vani", roles: { top: "admin" } }) }),
    defineFunction({
      name: "$boom",
      run: () => {
        throw new Error("kaboom")
      },
    }),
    defineFunction({ name: "$exec", tier: "unsafe", args: [arg.string()], run: (_ctx, cmd) => cmd }),
  )
