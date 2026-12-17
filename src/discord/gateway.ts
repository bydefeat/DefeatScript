import type { GatewayReceivePayload } from "discord-api-types/v10"
import { Intents } from "@/discord/events"

const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014])
const FRESH_SESSION_CODES = new Set([4007, 4009])
const PRIVILEGED = ["GuildMembers", "GuildPresences", "MessageContent"] as const
const URGENT = new Set([1, 2, 6])

const closeError = (code: number, intents: number): Error => {
  const asked = PRIVILEGED.filter((name) => intents & Intents[name])
  if (code !== 4014 || !asked.length) return new Error(`Gateway closed with code ${code}`)
  return new Error(
    `Gateway closed with code 4014: the bot asks for the privileged intents ${asked.join(", ")}; enable them in the Discord Developer Portal (Bot > Privileged Gateway Intents) or set the intents option`,
  )
}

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
  private failures = 0
  private helloTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setTimeout>
  private sent: number[] = []
  private identified = false
  private backlog: string[] = []
  private flushTimer?: ReturnType<typeof setTimeout>
  static helloTimeout = 20_000
  static commandsPerWindow = 115
  static commandWindow = 60_000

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
    const previous = this.ws
    this.ws = undefined
    previous?.close(4000)
    const base = resume && this.resumeUrl ? this.resumeUrl : this.options.url
    const url = new URL(base)
    url.searchParams.set("v", "10")
    url.searchParams.set("encoding", "json")
    const ws = new WebSocket(url)
    this.ws = ws
    this.identified = false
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
    clearTimeout(this.helloTimer)
    this.helloTimer = setTimeout(() => {
      if (this.ws !== ws) return
      this.options.onLifecycle?.("debug", "No Hello from the gateway, reconnecting")
      this.failures++
      this.reconnect(resume, this.backoff())
    }, Gateway.helloTimeout)
  }

  private backoff(): number {
    const base = this.options.reconnectDelay ?? 1000
    const n = Math.min(this.failures, 6)
    return Math.min(60_000, base * 2 ** n) * (0.75 + Math.random() * 0.5)
  }

  destroy(): void {
    this.destroyed = true
    clearTimeout(this.helloTimer)
    clearTimeout(this.retryTimer)
    clearTimeout(this.flushTimer)
    this.backlog = []
    this.stopHeartbeat()
    this.ws?.close(1000)
  }

  send(op: number, d: unknown): void {
    const frame = JSON.stringify({ op, d })
    if (URGENT.has(op)) {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(frame)
      return
    }
    if (this.ws?.readyState !== WebSocket.OPEN) return
    this.backlog.push(frame)
    this.flush()
  }

  private flush(): void {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    if (!this.identified) return
    const now = Date.now()
    while (this.sent.length && (this.sent[0] as number) <= now - Gateway.commandWindow) this.sent.shift()
    while (this.backlog.length && this.sent.length < Gateway.commandsPerWindow) {
      const frame = this.backlog.shift() as string
      if (this.ws?.readyState !== WebSocket.OPEN) continue
      this.ws.send(frame)
      this.sent.push(now)
    }
    if (this.backlog.length)
      this.flushTimer = setTimeout(() => this.flush(), (this.sent[0] as number) + Gateway.commandWindow - now)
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
        this.identified = true
        this.flush()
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
        this.retry(true)
        return
      case 9:
        if (payload.d) this.retry(true)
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

  private retry(resume: boolean): void {
    const delay = this.backoff()
    this.failures++
    this.reconnect(resume, delay)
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
      this.options.onError(closeError(code, this.options.intents))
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
