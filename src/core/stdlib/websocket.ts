import { isIP } from "node:net"
import { arg, defineFunction, defineModule } from "@/core/define"
import { checkUrl } from "@/core/net"
import { type Ctx, Resources } from "@/core/runtime/run"
import { toJSON, type Value } from "@/core/runtime/value"
import { parseJSON } from "@/core/stdlib/json"
import { DefeatError } from "@/core/syntax/ast"

const parse = (data: unknown): Value =>
  parseJSON(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer))

const params = (event: Event): Value[] => {
  const e = event as Event & { data?: unknown; code?: number; reason?: string; message?: string }
  if (event.type === "message") return [parse(e.data)]
  if (event.type === "close") return [e.code ?? 1005, e.reason ?? ""]
  if (event.type === "error") return [e.message ?? "error"]
  return []
}

/** Opens a socket to `host` once its address is allowed, registered with the run's resources. */
const open = async (ctx: Ctx, host: string): Promise<string | undefined> => {
  const url = await checkUrl(host, ctx.env.net, ["ws:", "wss:"], ctx.limits.signal)
  // a WebSocket resolves the host again itself: over plain ws: a host that answers with a public
  // address for the check and a private one for the connection (DNS rebinding) would reach
  // internal socket services. Over wss: such a host fails certificate validation, and an IP
  // address was checked as it is.
  const bare = url.hostname.replace(/^\[|\]$/g, "")
  if (url.protocol === "ws:" && !ctx.env.net.allowPrivate && !isIP(bare))
    throw new DefeatError(`$ws: use wss:// for ${bare}, plain ws:// is only allowed to IP addresses`)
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
}

/** $wsOn listeners added to each socket, under Resources.limits.listeners: a message runs them all */
const listeners = new WeakMap<WebSocket, number>()

export default defineModule({
  name: "websocket",
  functions: [
    defineFunction({
      name: "$ws",
      args: [arg.string()],
      run: async (ctx, host) => {
        const resources = ctx.resources
        if (resources.sockets.size + resources.connecting >= Resources.limits.sockets)
          throw new DefeatError(`$ws: too many sockets open (limit ${Resources.limits.sockets}); close some first`)
        // the place is taken now, before the address check waits: $ws calls running side by side
        // ($async) would otherwise all pass the check above before any of them had added its socket
        resources.connecting++
        try {
          return await open(ctx, host)
        } finally {
          resources.connecting--
        }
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
        // handlers run in the scope where they were added, each event's parameters in a frame of its
        // own: two events that overlap do not share them, and neither overwrites the caller's
        const scope = ctx.scope
        const ws = ctx.resources.sockets.get(id)
        if (!ws) return
        const count = listeners.get(ws) ?? 0
        if (count >= Resources.limits.listeners)
          throw new DefeatError(
            `$wsOn: a socket takes at most ${Resources.limits.listeners} listeners, every message runs them all`,
          )
        listeners.set(ws, count + 1)
        ws.addEventListener(listener, async (event) => {
          const forked = ctx.fork({ scope: scope.frame(), detached: true })
          params(event).forEach((value, i) => {
            const name = names[i]
            if (name) forked.scope.local(name, value)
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
          ws.send(typeof value === "string" ? value : (toJSON(value) ?? "null"))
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
