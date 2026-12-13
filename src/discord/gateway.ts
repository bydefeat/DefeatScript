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
    const base = resume && this.resumeUrl ? this.resumeUrl : this.options.url
    const url = new URL(base)
    url.searchParams.set("v", "10")
    url.searchParams.set("encoding", "json")
    const ws = new WebSocket(url)
    this.ws = ws
    this.options.onLifecycle?.("debug", `Connecting to ${url.host}${resume ? " (resume)" : ""}`)
    ws.onerror = () => this.options.onLifecycle?.("shardError", { shardId: this.shardId, error: "WebSocket error" })
    ws.onmessage = (e) => this.onPayload(JSON.parse(String(e.data)) as GatewayReceivePayload, resume)
    ws.onclose = (e) => {
      if (this.ws === ws) this.onClose(e.code)
    }
  }

  destroy(): void {
    this.destroyed = true
    this.stopHeartbeat()
    this.ws?.close(1000)
  }

  send(op: number, d: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }))
  }

  private onPayload(payload: GatewayReceivePayload, resume: boolean): void {
    switch (payload.op) {
      case 10: {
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
    if (delay) setTimeout(() => this.connect(resume), delay)
    else this.connect(resume)
  }

  private onClose(code: number): void {
    this.stopHeartbeat()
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
    setTimeout(() => this.connect(!fresh), this.options.reconnectDelay ?? 1000)
  }
}
