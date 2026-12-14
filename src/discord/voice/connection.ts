import { createSocket, type Socket } from "node:dgram"
import { DefeatError } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { openAudio } from "@/discord/voice/audio"
import { DAVE_VERSION, DaveSession } from "@/discord/voice/dave"
import { oggPackets, opusSamples } from "@/discord/voice/ogg"
import { discoveryRequest, ENCRYPTION_MODE, parseDiscovery, rtpHeader, SILENCE, sealPacket } from "@/discord/voice/rtp"

export const DAVE_REQUIRED =
  "the voice server rejected the DAVE end-to-end encryption handshake (required for non-Stage voice channels since March 2026)"

const CLOSE_REASONS: Record<number, string> = {
  4004: "voice authentication failed",
  4006: "voice session is no longer valid",
  4009: "voice session timed out",
  4011: "voice server not found",
  4014: "disconnected from the voice channel",
  4016: "unknown voice encryption mode",
  4017: DAVE_REQUIRED,
  4021: "voice gateway rate limited",
  4022: "voice call terminated",
}

interface VoicePayload {
  op: number
  d: Record<string, unknown>
  seq?: number
}

interface Pending {
  channel: string
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface Track {
  stopped: boolean
  abort: AbortController
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

export class VoiceConnection {
  readonly client: DefeatClient
  readonly guild: string
  channel?: string
  queue: string[] = []
  current?: string
  paused = false
  onDestroy?: () => void
  private sessionId?: string
  private token?: string
  private endpoint?: string
  private ws?: WebSocket
  private udp?: Socket
  private remote?: { ip: string; port: number }
  private ssrc = 0
  private key?: Uint8Array
  private seqAck = -1
  private heartbeat?: ReturnType<typeof setInterval>
  private acked = true
  private lost?: ReturnType<typeof setTimeout>
  private resumes = 0
  private sequence = 0
  private timestamp = 0
  private counter = 0
  private pending?: Pending
  private track?: Track
  private wake?: () => void
  private destroyed = false
  /** Tracks that are still loading, aborted by stop(), skip() and destroy() */
  private readonly loads = new Set<AbortController>()
  private dave?: DaveSession

  constructor(client: DefeatClient, guild: string) {
    this.client = client
    this.guild = guild
  }

  get ready(): boolean {
    return this.key !== undefined && this.ws?.readyState === WebSocket.OPEN
  }

  get playing(): boolean {
    return this.track !== undefined && !this.paused
  }

  join(channel: string, selfMute: boolean, selfDeaf: boolean, timeout = 15_000): Promise<void> {
    // reject() also clears the old join's timer, which would otherwise destroy the newer connection
    this.reject(new DefeatError("voice join superseded by another join"))
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending?.timer === timer) this.destroy(new DefeatError("timed out connecting to voice"))
      }, timeout)
      this.pending = { channel, resolve, reject, timer }
      this.client.gatewaySend(4, {
        guild_id: this.guild,
        channel_id: channel,
        self_mute: selfMute,
        self_deaf: selfDeaf,
      })
      this.settle()
    })
  }

  onVoiceState(d: { channel_id: string | null; session_id: string }): void {
    if (!d.channel_id) {
      this.destroy(new DefeatError("disconnected from the voice channel"))
      return
    }
    this.channel = d.channel_id
    this.sessionId = d.session_id
    this.connect()
    this.settle()
  }

  onVoiceServer(d: { token: string; endpoint: string | null }): void {
    if (!d.endpoint) return
    clearTimeout(this.lost)
    this.closeSocket()
    this.token = d.token
    this.endpoint = d.endpoint
    this.connect()
  }

  destroy(error: Error = new DefeatError("voice connection closed")): void {
    if (this.destroyed) return
    this.destroyed = true
    this.stop()
    clearTimeout(this.lost)
    this.closeSocket()
    this.udp?.close()
    this.client.gatewaySend(4, { guild_id: this.guild, channel_id: null, self_mute: false, self_deaf: false })
    this.reject(error)
    this.onDestroy?.()
  }

  async play(source: string): Promise<void> {
    const abort = new AbortController()
    // reachable while the track still loads, so stop() and destroy() can cancel the fetch or ffmpeg
    this.loads.add(abort)
    let packets: AsyncGenerator<Uint8Array>
    let first: IteratorResult<Uint8Array>
    try {
      packets = oggPackets(await openAudio(source, abort.signal, this.client.netPolicy))
      first = await packets.next()
    } catch (e) {
      // stopped or destroyed while loading: that is what was asked for, not a failure
      if (abort.signal.aborted) return
      throw e
    } finally {
      this.loads.delete(abort)
    }
    if (this.destroyed || abort.signal.aborted) {
      abort.abort()
      return void packets.return(undefined)
    }
    this.stopTrack()
    const track: Track = { stopped: false, abort }
    this.track = track
    this.current = source
    void this.stream(track, first, packets)
  }

  async enqueue(source: string): Promise<void> {
    if (this.track || this.loads.size) this.queue.push(source)
    else
      await this.play(source).catch((e) => {
        this.next()
        throw e
      })
  }

  skip(): void {
    this.stopTrack()
    this.next()
  }

  stop(): void {
    this.queue = []
    this.stopTrack()
  }

  pause(): boolean {
    if (!this.track || this.paused) return false
    this.paused = true
    return true
  }

  resume(): boolean {
    if (!this.paused) return false
    this.paused = false
    this.wake?.()
    return true
  }

  private connect(): void {
    if (this.destroyed || this.ws || !this.sessionId || !this.token || !this.endpoint) return
    this.open(false)
  }

  private open(resume: boolean): void {
    const base = this.endpoint?.includes("://") ? this.endpoint : `wss://${this.endpoint}`
    const ws = new WebSocket(`${base}/?v=8`)
    ws.binaryType = "arraybuffer"
    this.ws = ws
    if (!resume)
      this.dave = new DaveSession(
        this.client.user?.id ?? "0",
        this.channel ?? "0",
        (op, d) => this.send(op, d),
        (op, data) => {
          if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(Uint8Array.of(op, ...data))
        },
        (e) => (this.client.options.onError ?? console.error)(e),
      )
    ws.onopen = () => {
      if (resume)
        this.send(7, { server_id: this.guild, session_id: this.sessionId, token: this.token, seq_ack: this.seqAck })
      else
        this.send(0, {
          server_id: this.guild,
          user_id: this.client.user?.id,
          session_id: this.sessionId,
          token: this.token,
          max_dave_protocol_version: DAVE_VERSION,
        })
    }
    ws.onmessage = (e) => {
      // a replaced socket (heartbeat timeout, reconnect) must not drive the current session
      if (this.ws !== ws) return
      try {
        if (typeof e.data === "string") return this.onPayload(JSON.parse(e.data) as VoicePayload)
        const data = new Uint8Array(e.data as ArrayBuffer)
        this.seqAck = ((data[0] as number) << 8) | (data[1] as number)
        this.dave?.onBinary(data[2] as number, data.subarray(3))
      } catch (error) {
        ;(this.client.options.onError ?? console.error)(error)
      }
    }
    ws.onclose = (e) => {
      if (this.ws === ws) this.onClose(e.code)
    }
  }

  private onPayload({ op, d, seq }: VoicePayload): void {
    if (typeof seq === "number") this.seqAck = seq
    this.dave?.onJson(op, d)
    switch (op) {
      case 8:
        clearInterval(this.heartbeat)
        this.acked = true
        this.heartbeat = setInterval(() => {
          if (!this.acked) {
            const ws = this.ws
            this.onClose(1006)
            return ws?.close()
          }
          this.acked = false
          this.send(3, { t: Date.now(), seq_ack: this.seqAck })
        }, d.heartbeat_interval as number)
        return
      case 6:
        this.acked = true
        return
      case 2:
        this.discover(d as { ssrc: number; ip: string; port: number; modes: string[] }).catch((e) => this.destroy(e))
        return
      case 4:
        if (d.mode !== ENCRYPTION_MODE) {
          this.destroy(new DefeatError("unknown voice encryption mode"))
          return
        }
        this.key = new Uint8Array(d.secret_key as number[])
        this.resumes = 0
        this.settle()
        return
      case 9:
        this.resumes = 0
        return
    }
  }

  private async discover(d: { ssrc: number; ip: string; port: number; modes: string[] }): Promise<void> {
    if (!d.modes.includes(ENCRYPTION_MODE)) throw new DefeatError(`voice server does not offer ${ENCRYPTION_MODE}`)
    this.ssrc = d.ssrc
    this.remote = { ip: d.ip, port: d.port }
    this.udp?.close()
    const udp = createSocket("udp4")
    this.udp = udp
    udp.on("error", (e) => this.destroy(e))
    const request = discoveryRequest(d.ssrc)
    const local = await new Promise<{ address: string; port: number }>((resolve, reject) => {
      const retry = setInterval(() => udp.send(request, d.port, d.ip), 1000)
      const timer = setTimeout(() => {
        clearInterval(retry)
        reject(new DefeatError("voice IP discovery timed out"))
      }, 5000)
      const done = () => {
        clearInterval(retry)
        clearTimeout(timer)
      }
      udp.once("close", () => {
        done()
        reject(new DefeatError("voice UDP socket closed during IP discovery"))
      })
      udp.once("message", (msg) => {
        done()
        try {
          resolve(parseDiscovery(msg))
        } catch (e) {
          reject(e)
        }
      })
      udp.send(request, d.port, d.ip)
    })
    this.send(1, { protocol: "udp", data: { address: local.address, port: local.port, mode: ENCRYPTION_MODE } })
  }

  private onClose(code: number): void {
    clearInterval(this.heartbeat)
    this.ws = undefined
    if (this.destroyed) return
    const resume = (code === 4015 || code < 4000) && this.key !== undefined
    if ((resume || code === 4006 || code === 4009) && this.resumes++ < 5) {
      if (!resume) this.key = undefined
      setTimeout(() => {
        if (!this.destroyed && !this.ws) this.open(resume)
      }, 1000)
      return
    }
    this.key = undefined
    const error = new DefeatError(CLOSE_REASONS[code] ?? `voice connection closed with code ${code}`)
    if (code !== 4014) return void this.destroy(error)
    this.token = undefined
    this.lost = setTimeout(() => this.destroy(error), 5000)
  }

  private closeSocket(): void {
    clearInterval(this.heartbeat)
    const ws = this.ws
    this.ws = undefined
    this.key = undefined
    ws?.close(1000)
  }

  private send(op: number, d: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }))
  }

  private settle(): void {
    const p = this.pending
    if (!p || !this.ready || this.channel !== p.channel) return
    clearTimeout(p.timer)
    this.pending = undefined
    p.resolve()
  }

  private reject(error: Error): void {
    const p = this.pending
    if (!p) return
    clearTimeout(p.timer)
    this.pending = undefined
    p.reject(error)
  }

  private sendOpus(opus: Uint8Array): void {
    if (!this.udp || !this.key || !this.remote) return
    const frame = this.dave?.encrypt(opus) ?? opus
    const packet = sealPacket(this.key, rtpHeader(this.sequence, this.timestamp, this.ssrc), frame, this.counter)
    this.sequence = (this.sequence + 1) & 0xffff
    this.counter = (this.counter + 1) >>> 0
    this.udp.send(packet, this.remote.port, this.remote.ip)
  }

  private speaking(on: boolean): void {
    this.send(5, { speaking: on ? 1 : 0, delay: 0, ssrc: this.ssrc })
  }

  private async silence(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      this.sendOpus(SILENCE)
      this.timestamp = (this.timestamp + 960) >>> 0
      await sleep(20)
    }
    this.speaking(false)
  }

  private async stream(track: Track, first: IteratorResult<Uint8Array>, packets: AsyncGenerator<Uint8Array>) {
    let next = performance.now()
    let talking = false
    try {
      for (let r = first; !r.done && !track.stopped; r = await packets.next()) {
        if (this.paused) {
          if (talking) await this.silence()
          talking = false
          while (this.paused && !track.stopped) await new Promise<void>((resolve) => (this.wake = resolve))
          if (track.stopped) break
          next = performance.now()
        }
        if (!talking) this.speaking(true)
        talking = true
        const samples = opusSamples(r.value)
        this.sendOpus(r.value)
        this.timestamp = (this.timestamp + samples) >>> 0
        next = Math.max(next, performance.now() - 60) + samples / 48
        await sleep(next - performance.now())
      }
    } catch (e) {
      if (!track.stopped) (this.client.options.onError ?? console.error)(e)
    } finally {
      void packets.return(undefined)
      if (talking && (this.track === track || !this.track)) await this.silence()
      if (this.track === track) {
        this.track = undefined
        this.current = undefined
        this.next()
      }
    }
  }

  private stopTrack(): void {
    for (const load of this.loads) load.abort()
    if (!this.track) return
    this.track.stopped = true
    this.track.abort.abort()
    this.track = undefined
    this.current = undefined
    this.paused = false
    this.wake?.()
  }

  private next(): void {
    const source = this.queue.shift()
    if (source)
      this.play(source).catch((e) => {
        ;(this.client.options.onError ?? console.error)(e)
        this.next()
      })
  }
}
