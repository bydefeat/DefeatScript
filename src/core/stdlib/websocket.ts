import { arg, defineFunction, defineModule } from "@/core/define"
import type { Value } from "@/core/runtime/value"
import { parseJSON } from "@/core/stdlib/json"

const sockets = new Map<number, WebSocket>()
let nextId = 0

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
      run: (_ctx, host) => {
        const ws = new WebSocket(host)
        ws.binaryType = "arraybuffer"
        const id = ++nextId
        sockets.set(id, ws)
        ws.addEventListener("close", () => sockets.delete(id))
        return id
      },
    }),
    defineFunction({
      name: "$wsClose",
      args: [arg.number(), arg.number().optional()],
      run: (_ctx, id, code) => sockets.get(id)?.close(code),
    }),
    defineFunction({
      name: "$wsOn",
      args: [arg.number(), arg.string(), arg.lazy(), arg.string().rest()],
      run: (ctx, id, listener, callback, names) => {
        sockets.get(id)?.addEventListener(listener, async (event) => {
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
      args: [arg.number(), arg.any(), arg.lazy().optional(), arg.string().optional()],
      run: async (ctx, id, value, callback, variable) => {
        const ws = sockets.get(id)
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
      args: [arg.number()],
      run: (_ctx, id) => {
        const ws = sockets.get(id)
        return ws ? ["Connecting", "Open", "Closing", "Closed"][ws.readyState] : undefined
      },
    }),
  ],
})
