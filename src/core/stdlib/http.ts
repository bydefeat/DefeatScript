import { arg, defineFunction, defineModule } from "@/core/define"
import { guardedFetch, readBody } from "@/core/net"
import type { Ctx } from "@/core/runtime/run"
import type { Value } from "@/core/runtime/value"
import { encode } from "@/core/stdlib/crypto"
import { quoteBigIntegers } from "@/core/stdlib/json"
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

const decode = async (ctx: Ctx, res: Response, forced?: string): Promise<Value> => {
  const bytes = await readBody(res, ctx.env.net.maxBytes)
  const text = () => new TextDecoder().decode(bytes)
  const type = res.headers.get("content-type")?.split(";")[0] ?? ""
  // snowflakes and other 64-bit ids keep their exact digits, as with $jsonParse
  if (forced === "Json" || (!forced && type === "application/json"))
    return JSON.parse(quoteBigIntegers(text())) as Value
  if (forced === "Text") return text()
  if (type.includes("image")) return encode(bytes, "base64")
  return text()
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
        if (!form) return
        const res = await guardedFetch(source, {}, ctx.env.net, ctx.limits.signal)
        const type = res.headers.get("content-type") ?? "application/octet-stream"
        const blob = new Blob([await readBody(res, ctx.env.net.maxBytes)], { type })
        form.append(key, blob, new URL(source).pathname.split("/").pop() || "file")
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
        // fetch refuses these outright; said here, instead of a request that silently returns nothing
        if ((body !== undefined || form !== undefined) && /^(get|head)$/i.test(method))
          throw new DefeatError(`$httpRequest: a ${method.toUpperCase()} request cannot have a body`)
        const started = performance.now()
        // a URL the policy refuses is an error the script should see (DefeatError), a host that is down is not
        const res = await guardedFetch(
          url,
          { method, headers, body: body ?? form },
          ctx.env.net,
          ctx.limits.signal,
        ).catch((e) => {
          if (e instanceof DefeatError) throw e
          return undefined
        })
        if (!res) return undefined
        http(ctx).response = { headers: res.headers, ping: performance.now() - started }
        ctx.scope.set(variable ?? "result", await decode(ctx, res, contentType))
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
