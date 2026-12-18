import type { ServerWebSocket } from "bun"

export interface Post {
  channel: string
  body: Record<string, unknown> & { content?: string; embeds?: Record<string, unknown>[] }
}

export function fakeDiscord() {
  const posts: Post[] = []
  const received: { op: number; d: unknown }[] = []
  const queries: string[] = []
  const requests: { method: string; path: string; body: unknown; reason: string | null }[] = []
  const routes = new Map<string, unknown>()
  const sockets: ServerWebSocket<unknown>[] = []
  let seq = 0
  let rateLimited = 0

  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    async fetch(req, srv): Promise<Response | undefined> {
      const url = new URL(req.url)
      if (url.pathname === "/gateway") {
        queries.push(url.search)
        return srv.upgrade(req, { data: undefined }) ? undefined : new Response("upgrade failed", { status: 400 })
      }
      if (url.pathname.startsWith("/api/") && url.pathname !== "/api/gateway/bot") {
        const text = await req.clone().text()
        requests.push({
          method: req.method,
          path: url.pathname.slice(4),
          body: text ? JSON.parse(text) : undefined,
          reason: req.headers.get("x-audit-log-reason"),
        })
      }
      const route = routes.get(`${req.method} ${url.pathname.slice(4)}`)
      if (typeof route === "function") {
        const out = route(url)
        return out instanceof Response ? out : Response.json(out)
      }
      if (route !== undefined) return route === null ? new Response(null, { status: 204 }) : Response.json(route)
      if (url.pathname === "/api/gateway/bot")
        return Response.json({
          url: `ws://localhost:${server.port}/gateway`,
          session_start_limit: { max_concurrency: 16 },
        })
      if (url.pathname === "/api/channels/429/messages" && rateLimited++ === 0) {
        return Response.json({ retry_after: 0.01, global: false }, { status: 429 })
      }
      const match = url.pathname.match(/^\/api\/channels\/(\d+)\/messages$/)
      if (match && req.method === "POST") {
        const channel = match[1] as string
        posts.push({ channel, body: (await req.json()) as Post["body"] })
        return Response.json({ id: `m${posts.length}`, channel_id: channel })
      }
      return Response.json({ message: "Unknown route" }, { status: 404 })
    },
    websocket: {
      open(ws) {
        sockets.push(ws)
        ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))
      },
      message(ws, raw) {
        const payload = JSON.parse(String(raw)) as { op: number; d: unknown }
        received.push(payload)
        if (payload.op === 1) ws.send(JSON.stringify({ op: 11 }))
        if (payload.op === 2 && (payload.d as { token: string }).token === "bad") ws.close(4004, "auth failed")
        else if (payload.op === 2) {
          send(ws, "READY", {
            session_id: "session-1",
            resume_gateway_url: `ws://localhost:${server.port}/gateway`,
            user: { id: "1", username: "defeat" },
          })
        }
        if (payload.op === 6) send(ws, "RESUMED", {})
      },
    },
  })

  const send = (ws: ServerWebSocket<unknown>, t: string, d: unknown) =>
    ws.send(JSON.stringify({ op: 0, s: ++seq, t, d }))

  const latest = () => sockets[sockets.length - 1] as ServerWebSocket<unknown>

  return {
    api: `http://localhost:${server.port}/api`,
    posts,
    requests,
    routes,
    received,
    queries,
    sockets,
    dispatch: (t: string, d: unknown) => send(latest(), t, d),
    raw: (payload: unknown) => latest().send(JSON.stringify(payload)),
    message: (content: string, author: Record<string, unknown> = { id: "300", username: "vani" }, channel = "200") =>
      send(latest(), "MESSAGE_CREATE", { id: "100", channel_id: channel, guild_id: "400", content, author }),
    stop: () => server.stop(true),
  }
}

export async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const start = performance.now()
  while (!check()) {
    if (performance.now() - start > ms) throw new Error("timed out waiting for condition")
    await new Promise((r) => setTimeout(r, 5))
  }
}
