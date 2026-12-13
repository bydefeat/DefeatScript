import { arg, defineFunction, defineModule } from "@/core/define"
import type { Ctx } from "@/core/runtime/run"
import type { Value } from "@/core/runtime/value"
import { encode } from "@/core/stdlib/crypto"
import { DefeatError } from "@/core/syntax/ast"

interface Http {
  headers: Record<string, string>
  body?: string
  form?: FormData
  contentType?: string
  response?: { headers: Headers; ping: number }
}

const states = new WeakMap<Ctx, Http>()
const http = (ctx: Ctx) => {
  const state = states.get(ctx) ?? { headers: {} }
  states.set(ctx, state)
  return state
}

const decode = async (res: Response, forced?: string): Promise<Value> => {
  if (forced === "Json") return res.json()
  if (forced === "Text") return res.text()
  const type = res.headers.get("content-type")?.split(";")[0] ?? ""
  if (type === "application/json") return res.json()
  if (type.includes("image")) return encode(new Uint8Array(await res.arrayBuffer()), "base64")
  return res.text()
}

export default defineModule({
  name: "http",
  functions: [
    defineFunction({
      name: "$httpAddForm",
      run: (ctx) => {
        http(ctx).form = new FormData()
      },
    }),
    defineFunction({
      name: "$httpAddHeader",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, name, values) => {
        http(ctx).headers[name] = values.join(";")
      },
    }),
    defineFunction({
      name: "$httpAppendFile",
      args: [arg.string(), arg.string()],
      run: async (ctx, key, source) => {
        if (!/^https?:\/\//.test(source)) throw new DefeatError("$httpAppendFile needs an http(s) URL")
        const form = http(ctx).form
        if (form)
          form.append(
            key,
            await (await fetch(source, { signal: ctx.limits.signal })).blob(),
            new URL(source).pathname.split("/").pop() || "file",
          )
      },
    }),
    defineFunction({
      name: "$httpAppendValue",
      args: [arg.string(), arg.string()],
      run: (ctx, key, value) => {
        http(ctx).form?.append(key, value)
      },
    }),
    defineFunction({
      name: "$httpGetHeader",
      args: [arg.string()],
      run: (ctx, name) => http(ctx).response?.headers.get(name) ?? undefined,
    }),
    defineFunction({ name: "$httpPing", run: (ctx) => Math.round(http(ctx).response?.ping ?? 0) }),
    defineFunction({
      name: "$httpRemoveHeader",
      args: [arg.string()],
      run: (ctx, name) => {
        delete http(ctx).headers[name]
      },
    }),
    defineFunction({
      name: "$httpRequest",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, url, method, variable) => {
        const { headers, body, form, contentType } = http(ctx)
        states.delete(ctx)
        const started = performance.now()
        const res = await fetch(url, { method, headers, body: body ?? form, signal: ctx.limits.signal }).catch(
          () => undefined,
        )
        if (!res) return undefined
        http(ctx).response = { headers: res.headers, ping: performance.now() - started }
        ctx.scope.set(variable ?? "result", await decode(res, contentType))
        return res.status
      },
    }),
    defineFunction({
      name: "$httpResult",
      brackets: false,
      args: [arg.string().rest()],
      run: (ctx, keys) => {
        let value = ctx.scope.get("result")
        for (const key of keys ?? []) {
          if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined
          value = (value as Record<string, Value>)[key]
        }
        return value
      },
    }),
    defineFunction({
      name: "$httpSetBody",
      args: [arg.string()],
      run: (ctx, body) => {
        http(ctx).body = body
      },
    }),
    defineFunction({
      name: "$httpSetContentType",
      args: [arg.enum(["Json", "Text"])],
      run: (ctx, type) => {
        http(ctx).contentType = type
      },
    }),
  ],
})
