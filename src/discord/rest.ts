import { setTimeout as sleep } from "node:timers/promises"
import { VERSION } from "@/core/version"
import type { FileUpload } from "@/discord/container"

export class DiscordAPIError extends Error {
  readonly status: number
  readonly code: number | undefined

  constructor(status: number, message: string, code?: number) {
    super(`Discord API ${status}: ${message}`)
    this.name = "DiscordAPIError"
    this.status = status
    this.code = code
  }
}

const IDEMPOTENT = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"])
const RETRIES = 2
const TRANSIENT = new Set([500, 502, 503, 504])

const failure = (e: unknown, timeout: number) =>
  e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")
    ? `request timed out after ${Math.round(timeout)} ms`
    : `network error: ${String(e)}`

export const routeKey = (method: string, path: string) =>
  `${method} ${path
    .split("?")[0]
    ?.replace(/(?<!\/(?:channels|guilds|webhooks))\/\d{16,20}/g, "/:id")
    .replace(/\/reactions\/[^/]+/, "/reactions/:emoji")}`

export const majorOf = (path: string): string => {
  const m = /^\/(?:channels|guilds)\/\d+|^\/(?:webhooks|interactions)\/\d+\/[^/?]+/.exec(path)
  return m ? m[0] : "global"
}

export interface RateLimitInfo {
  method: string
  path: string
  route: string
  bucket?: string
  retryAfter: number
  global: boolean
  scope?: string
}

const INVALID_WINDOW = 10 * 60_000

const hasControl = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return true
  }
  return false
}

export class Rest {
  private readonly token: string
  private readonly api: string
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly buckets = new Map<string, number>()
  private readonly hashes = new Map<string, string>()
  private globalUntil = 0
  private second = { start: 0, count: 0 }
  private invalid = { start: 0, count: 0, warned: false }
  globalLimit = 50
  invalidLimit = 9_000
  onRateLimit?: (info: RateLimitInfo) => void
  onInvalid?: () => void
  onWarning?: (message: string) => void
  guard?: (method: string, path: string, body?: unknown) => void | Promise<void>

  timeout = 15_000

  constructor(token: string, api = "https://discord.com/api/v10") {
    this.token = token
    this.api = api
  }

  private block(key: string, until: number): void {
    this.buckets.set(key, until)
    if (this.buckets.size > 1000) {
      const now = Date.now()
      for (const [k, t] of this.buckets) if (t <= now) this.buckets.delete(k)
    }
  }

  request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    files?: FileUpload[],
  ): Promise<T> {
    const route = path.split("?")[0] as string
    if (hasControl(path) || /[#\\]/.test(path) || /%2f|%5c|(^|\/)(\.|%2e){1,2}(\/|$)/i.test(route))
      return Promise.reject(new Error(`Invalid Discord API path: ${path}`))
    let guarded: void | Promise<void>
    try {
      guarded = this.guard?.(method, path, body)
    } catch (e) {
      return Promise.reject(e)
    }
    if (guarded instanceof Promise) return guarded.then(() => this.enqueue<T>(method, path, body, headers, files))
    return this.enqueue<T>(method, path, body, headers, files)
  }

  private queueKey(route: string, path: string): string {
    const hash = this.hashes.get(route)
    if (!hash) return route
    this.hashes.delete(route)
    this.hashes.set(route, hash)
    return `${hash} ${majorOf(path)}`
  }

  get invalidRequests(): number {
    return Date.now() - this.invalid.start < INVALID_WINDOW ? this.invalid.count : 0
  }

  private countInvalid(): void {
    try {
      this.onInvalid?.()
    } catch {}
    const now = Date.now()
    if (now - this.invalid.start >= INVALID_WINDOW) this.invalid = { start: now, count: 0, warned: false }
    const count = ++this.invalid.count
    if (!this.invalid.warned && count >= this.invalidLimit / 2) {
      this.invalid.warned = true
      this.onWarning?.(
        `${count} Discord requests were refused (401, 403 or 429) in under 10 minutes; at 10000 Discord bans the bot's IP for an hour. Requests stop at ${this.invalidLimit}.`,
      )
    }
    if (count === this.invalidLimit)
      this.onWarning?.(`${count} refused Discord requests in 10 minutes: requests are paused until the window ends`)
  }

  private async globalSlot(path: string): Promise<void> {
    if (path.startsWith("/interactions/")) return
    for (;;) {
      const now = Date.now()
      if (now - this.second.start >= 1000) this.second = { start: now, count: 0 }
      if (this.second.count < this.globalLimit) {
        this.second.count++
        return
      }
      await sleep(this.second.start + 1000 - now)
    }
  }

  private enqueue<T>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    files?: FileUpload[],
  ): Promise<T> {
    const route = routeKey(method, path)
    const key = this.queueKey(route, path)
    let previous = this.queues.get(key) ?? Promise.resolve()
    const early = key === route ? undefined : this.queues.get(route)
    if (early) {
      const before = previous
      previous = Promise.allSettled([before, early])
    }
    const next = previous.then(
      () => this.send<T>(key, method, path, body, headers, files, 0, false),
      () => this.send<T>(key, method, path, body, headers, files, 0, false),
    )
    this.queues.set(key, next)
    const cleanup = () => {
      if (this.queues.get(key) === next) this.queues.delete(key)
    }
    next.then(cleanup, cleanup)
    return next
  }

  private async send<T>(
    key: string,
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string> | undefined,
    files: FileUpload[] | undefined,
    attempt: number,
    uncertain: boolean,
  ): Promise<T> {
    if (this.invalidRequests >= this.invalidLimit) {
      const wait = Math.ceil((this.invalid.start + INVALID_WINDOW - Date.now()) / 1000)
      throw new DiscordAPIError(
        0,
        `paused: ${this.invalidRequests} refused requests in 10 minutes, close to Discord's IP ban; resuming in ${wait}s`,
      )
    }
    const current = this.queueKey(routeKey(method, path), path)
    const global = path.startsWith("/interactions/") ? 0 : this.globalUntil
    const waitUntil = Math.max(global, this.buckets.get(key) ?? 0, this.buckets.get(current) ?? 0)
    this.buckets.delete(key)
    this.buckets.delete(current)
    if (waitUntil > Date.now()) await sleep(waitUntil - Date.now())
    await this.globalSlot(path)

    let payload: string | FormData | undefined =
      body === undefined || body instanceof FormData ? body : JSON.stringify(body)
    let timeout = this.timeout
    if (files?.length) {
      const form = new FormData()
      if (typeof payload === "string") form.append("payload_json", payload)
      files.forEach((f, i) => {
        const blob = new Blob([f.data as BlobPart])
        timeout += blob.size / 50
        form.append(`files[${i}]`, blob, f.name)
      })
      payload = form
    }
    const retry = async (why: string): Promise<T> => {
      if (!IDEMPOTENT.has(method) || attempt >= RETRIES) throw new DiscordAPIError(0, why)
      await sleep(250 * 2 ** attempt + Math.random() * 250)
      return this.send(key, method, path, body, headers, files, attempt + 1, true)
    }
    let res: Response
    try {
      res = await fetch(this.api + path, {
        method,
        headers: {
          Authorization: `Bot ${this.token}`,
          "User-Agent": `DiscordBot (https://github.com/bydefeat/DefeatScript, ${VERSION})`,
          ...(typeof payload === "string" ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        body: payload,
        signal: AbortSignal.timeout(Math.ceil(timeout)),
      })
    } catch (e) {
      return retry(failure(e, timeout))
    }

    const route = routeKey(method, path)
    const hash = res.headers.get("x-ratelimit-bucket") ?? undefined
    if (hash && this.hashes.get(route) !== hash) {
      if (this.hashes.size >= 5000) this.hashes.delete(this.hashes.keys().next().value as string)
      this.hashes.set(route, hash)
    }
    const bucket = hash ? `${hash} ${majorOf(path)}` : key
    const remaining = res.headers.get("x-ratelimit-remaining")
    const resetAfter = res.headers.get("x-ratelimit-reset-after")
    if (remaining !== null && resetAfter !== null && Number(remaining) <= 0)
      this.block(bucket, Date.now() + Number(resetAfter) * 1000)

    if (res.status === 401 || res.status === 403) this.countInvalid()
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retry_after?: number; global?: boolean }
      const scope = res.headers.get("x-ratelimit-scope") ?? undefined
      if (scope !== "shared") this.countInvalid()
      const ms = (data.retry_after ?? (Number(res.headers.get("retry-after")) || 1)) * 1000
      const global = data.global === true || scope === "global"
      if (global) this.globalUntil = Date.now() + ms
      else this.block(bucket, Date.now() + ms)
      this.onRateLimit?.({ method, path, route, bucket: hash, retryAfter: ms, global, scope })
      if (attempt >= 3) throw new DiscordAPIError(429, "Too many requests")
      await sleep(ms)
      return this.send(key, method, path, body, headers, files, attempt + 1, uncertain)
    }

    if (res.status === 404 && method === "DELETE" && uncertain) {
      await res.body?.cancel().catch(() => {})
      return undefined as T
    }

    if (TRANSIENT.has(res.status) && IDEMPOTENT.has(method) && attempt < RETRIES) {
      await res.body?.cancel().catch(() => {})
      return retry(`${res.status}`)
    }

    let text: string
    try {
      text = await res.text()
    } catch (e) {
      if (!res.ok) throw new DiscordAPIError(res.status, res.statusText)
      return retry(`reading the response failed: ${failure(e, timeout)}`)
    }
    let data: unknown
    try {
      data = text === "" ? undefined : JSON.parse(text)
    } catch {
      if (res.ok) throw new DiscordAPIError(res.status, "the response is not JSON")
    }
    if (!res.ok) {
      const error = (data ?? {}) as { message?: string; code?: number }
      throw new DiscordAPIError(res.status, error.message ?? res.statusText, error.code)
    }
    return data as T
  }
}
