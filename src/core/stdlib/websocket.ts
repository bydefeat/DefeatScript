import { arg, defineFunction, defineModule } from "@/core/define"
import { checkUrl } from "@/core/net"
import type { Value } from "@/core/runtime/value"
import { parseJSON } from "@/core/stdlib/json"

const parse = (data: unknown): Value =>
  parseJSON(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer))

const params = (event: Event): Value[] => {
  const e = event as Event & { data?: unknown; code?: number; reason?: string; message?: string }
  if (event.type === "message") return [parse(e.data)]
  if (event.type === "close") return [e.code ?? 1005, e.reason ?? ""]
  if (event.type === "error") return [e.message ?? "error"]
  return []
}

export default defineModule({
  name: "websocket",
  functions: [
    defineFunction({
      name: "$ws",
      args: [arg.string()],
      run: async (ctx, host) => {
        const url = await checkUrl(host, ctx.env.net, ["ws:", "wss:"], ctx.limits.signal)
        if (ctx.cancelled) return undefined
        const ws = new WebSocket(url)
        ws.binaryType = "arraybuffer"
        // the socket belongs to whoever owns the run: when they cancel it (destroy, stop), it closes too
        const cancel = ctx.env.cancel
        if (cancel) {
          const close = () => ws.close()
          cancel.addEventListener("abort", close, { once: true })
          ws.addEventListener("close", () => cancel.removeEventListener("abort", close), { once: true })
        }
        return ctx.resources.addSocket(ws)
      },
    }),
    defineFunction({
      name: "$wsClose",
      args: [arg.string(), arg.number().optional()],
      run: (ctx, id, code) => ctx.resources.sockets.get(id)?.close(code),
    }),
    defineFunction({
      name: "$wsOn",
      args: [arg.string(), arg.string(), arg.lazy(), arg.string().rest()],
      run: (ctx, id, listener, callback, names) => {
        ctx.resources.sockets.get(id)?.addEventListener(listener, async (event) => {
          // each event runs on its own context, so overlapping events don't share one scope or step budget
          const forked = ctx.fork()
          params(event).forEach((value, i) => {
            const name = names[i]
            if (name) forked.scope.set(name, value)
          })
          await Promise.resolve()
            .then(() => callback(forked))
            .catch((e) => ctx.onError?.(e))
        })
      },
    }),
    defineFunction({
      name: "$wsSend",
      args: [arg.string(), arg.any(), arg.lazy().optional(), arg.string().optional()],
      run: async (ctx, id, value, callback, variable) => {
        const ws = ctx.resources.sockets.get(id)
        if (!ws) return
        let error: Value = null
        try {
          ws.send(typeof value === "string" ? value : JSON.stringify(value))
        } catch (e) {
          error = e instanceof Error ? e.message : String(e)
        }
        if (variable) ctx.scope.set(variable, error)
        if (callback) await callback()
      },
    }),
    defineFunction({
      name: "$wsState",
      args: [arg.string()],
      run: (ctx, id) => {
        const ws = ctx.resources.sockets.get(id)
        return ws ? ["Connecting", "Open", "Closing", "Closed"][ws.readyState] : undefined
      },
    }),
  ],
})
