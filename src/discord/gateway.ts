import type { GatewayReceivePayload } from "discord-api-types/v10"

const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014])
const FRESH_SESSION_CODES = new Set([4007, 4009])

export interface GatewayOptions {
  token: string
  intents: number
  url: string
  onDispatch: (event: string, data: unknown) => void
  onError: (error: Error) => void
  onLifecycle?: (event: "shardDisconnect" | "shardReconnecting" | "shardError" | "debug", data: unknown) => void
  reconnectDelay?: number
  shard?: [number, number]
}

export class Gateway {
  ping = -1
  private readonly options: GatewayOptions
  private ws?: WebSocket
  private sessionId?: string
  private resumeUrl?: string
  private seq: number | null = null
  private heartbeat?: ReturnType<typeof setInterval>
  private firstBeat?: ReturnType<typeof setTimeout>
  private acked = true
  private sentAt = 0
  private destroyed = false
  /** Connections in a row that ended before READY or RESUMED, for the reconnect backoff. */
  private failures = 0
  private helloTimer?: ReturnType<typeof setTimeout>
  /** The one pending reconnect: a new one replaces it, so attempts never run side by side */
  private retryTimer?: ReturnType<typeof setTimeout>
  /** Milliseconds to wait for Hello before the connection counts as dead. */
  static helloTimeout = 20_000

  get shardId(): number {
    return this.options.shard?.[0] ?? 0
  }

  get ready(): boolean {
    return this.sessionId !== undefined && this.ws?.readyState === WebSocket.OPEN
  }

  constructor(options: GatewayOptions) {
    this.options = options
  }

  connect(resume = false): void {
    if (this.destroyed) return
    clearTimeout(this.retryTimer)
    // one socket per shard: an earlier one still open is dropped (its events are ignored once replaced)
    const previous = this.ws
    this.ws = undefined
    previous?.close(4000)
    const base = resume && this.resumeUrl ? this.resumeUrl : this.options.url
    const url = new URL(base)
    url.searchParams.set("v", "10")
    url.searchParams.set("encoding", "json")
    const ws = new WebSocket(url)
    this.ws = ws
    this.options.onLifecycle?.("debug", `Connecting to ${url.host}${resume ? " (resume)" : ""}`)
    ws.onerror = () => this.options.onLifecycle?.("shardError", { shardId: this.shardId, error: "WebSocket error" })
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      let payload: GatewayReceivePayload
      try {
        payload = JSON.parse(String(e.data)) as GatewayReceivePayload
      } catch {
        return this.options.onLifecycle?.("debug", "Ignored a gateway frame that is not JSON")
      }
      this.onPayload(payload, resume)
    }
    ws.onclose = (e) => {
      if (this.ws === ws) this.onClose(e.code)
    }
    // a socket that opens but never says Hello would otherwise hang this shard forever
    clearTimeout(this.helloTimer)
    this.helloTimer = setTimeout(() => {
      if (this.ws !== ws) return
      this.options.onLifecycle?.("debug", "No Hello from the gateway, reconnecting")
      this.failures++
      this.reconnect(resume, this.backoff())
    }, Gateway.helloTimeout)
  }

  /** Delay before the next attempt: doubling with every failure in a row, with jitter, at most a minute. */
  private backoff(): number {
    const base = this.options.reconnectDelay ?? 1000
    const n = Math.min(this.failures, 6)
    return Math.min(60_000, base * 2 ** n) * (0.75 + Math.random() * 0.5)
  }

  destroy(): void {
    this.destroyed = true
    clearTimeout(this.helloTimer)
    clearTimeout(this.retryTimer)
    this.stopHeartbeat()
    this.ws?.close(1000)
  }

  send(op: number, d: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }))
  }

  private onPayload(payload: GatewayReceivePayload, resume: boolean): void {
    switch (payload.op) {
      case 10: {
        clearTimeout(this.helloTimer)
        this.startHeartbeat(payload.d.heartbeat_interval)
        if (resume && this.sessionId) {
          this.send(6, { token: this.options.token, session_id: this.sessionId, seq: this.seq })
        } else {
          this.send(2, {
            token: this.options.token,
            intents: this.options.intents,
            properties: { os: "unknown", browser: "defeatscript", device: "defeatscript" },
            shard: this.options.shard,
          })
        }
        return
      }
      case 11:
        this.acked = true
        this.ping = Math.round(performance.now() - this.sentAt)
        return
      case 1:
        this.beat()
        return
      case 7:
        this.reconnect(true)
        return
      case 9:
        if (payload.d) this.reconnect(true)
        else {
          this.sessionId = undefined
          this.seq = null
          this.reconnect(false, 1000 + Math.random() * 4000)
        }
        return
      case 0:
        this.seq = payload.s
        if (payload.t === "READY" || payload.t === "RESUMED") this.failures = 0
        if (payload.t === "READY") {
          this.sessionId = payload.d.session_id
          this.resumeUrl = payload.d.resume_gateway_url
          this.beat()
        }
        this.options.onDispatch(payload.t, payload.d)
        return
    }
  }

  private startHeartbeat(interval: number): void {
    this.stopHeartbeat()
    this.acked = true
    this.firstBeat = setTimeout(() => {
      this.beat()
      this.heartbeat = setInterval(() => {
        if (!this.acked) this.reconnect(true)
        else this.beat()
      }, interval)
    }, interval * Math.random())
  }

  private stopHeartbeat(): void {
    clearTimeout(this.firstBeat)
    clearInterval(this.heartbeat)
  }

  private beat(): void {
    this.acked = false
    this.sentAt = performance.now()
    this.send(1, this.seq)
  }

  private reconnect(resume: boolean, delay = 0): void {
    this.options.onLifecycle?.("shardReconnecting", { shardId: this.shardId })
    this.stopHeartbeat()
    const old = this.ws
    this.ws = undefined
    old?.close(4000)
    this.schedule(resume, delay)
  }

  private schedule(resume: boolean, delay: number): void {
    clearTimeout(this.retryTimer)
    clearTimeout(this.helloTimer)
    if (delay) this.retryTimer = setTimeout(() => this.connect(resume), delay)
    else this.connect(resume)
  }

  private onClose(code: number): void {
    this.stopHeartbeat()
    clearTimeout(this.helloTimer)
    this.ws = undefined
    if (this.destroyed) return
    this.options.onLifecycle?.("shardDisconnect", { shardId: this.shardId, code })
    if (FATAL_CLOSE_CODES.has(code)) {
      this.options.onError(new Error(`Gateway closed with code ${code}`))
      return
    }
    const fresh = FRESH_SESSION_CODES.has(code)
    if (fresh) {
      this.sessionId = undefined
      this.seq = null
    }
    const delay = this.backoff()
    this.failures++
    this.schedule(!fresh, delay)
  }
}
