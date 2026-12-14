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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Sending these twice does what sending them once does, so a lost or failed attempt can be retried. */
const IDEMPOTENT = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"])
const RETRIES = 2
/** Server errors that say the request did not get through, worth another try for idempotent requests. */
const TRANSIENT = new Set([500, 502, 503, 504])

const failure = (e: unknown, timeout: number) =>
  e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")
    ? `request timed out after ${Math.round(timeout)} ms`
    : `network error: ${String(e)}`

export const routeKey = (method: string, path: string) =>
  `${method} ${path
    .split("?")[0]
    ?.replace(/(?<!\/(?:channels|guilds|webhooks))\/\d{16,20}/g, "/:id")
    // every emoji of a message shares one limit
    .replace(/\/reactions\/[^/]+/, "/reactions/:emoji")}`

/**
 * What a Discord rate limit bucket is kept per, besides its hash: the channel, guild or webhook (with
 * its token) a path starts with. Two routes that share a bucket hash share it only for the same one.
 */
export const majorOf = (path: string): string => {
  const m = /^\/(?:channels|guilds)\/\d+|^\/(?:webhooks|interactions)\/\d+\/[^/?]+/.exec(path)
  return m ? m[0] : "global"
}

/** A rate limit Discord answered with (429), as onRateLimit receives it */
export interface RateLimitInfo {
  method: string
  path: string
  /** The route, IDs other than the major one replaced */
  route: string
  /** Discord's bucket hash, when it sent one */
  bucket?: string
  /** Milliseconds until the request may be sent again */
  retryAfter: number
  /** Whether it held every route: the bot's global limit */
  global: boolean
  /** user, global or shared (a resource's own limit, which does not count against the bot) */
  scope?: string
}

/** Discord bans the bot's IP for an hour once it gets this many 401, 403 and 429 answers in 10 minutes */
const INVALID_WINDOW = 10 * 60_000

/** Whether text holds a control character (U+0000-U+001F or U+007F) */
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
  /** When an exhausted bucket opens again, by queue key */
  private readonly buckets = new Map<string, number>()
  /** Discord's bucket hash of each route seen, most recently used last: routes that share one share a queue */
  private readonly hashes = new Map<string, string>()
  private globalUntil = 0
  private second = { start: 0, count: 0 }
  private invalid = { start: 0, count: 0, warned: false }
  /**
   * Requests sent per second across all routes, interaction callbacks aside. Discord's global limit is
   * 50; staying under it here means waiting a moment instead of a 429 for everything at once.
   */
  globalLimit = 50
  /**
   * 401, 403 and 429 answers in 10 minutes after which requests are refused until the 10 minutes are
   * over. At 10 000 Discord bans the IP for an hour, which takes the whole bot down: refusing some
   * requests first keeps the bot up.
   */
  invalidLimit = 9_000
  /** Told of every 429, for logs and metrics */
  onRateLimit?: (info: RateLimitInfo) => void
  /**
   * Told of every 401, 403 and 429 that counts towards Discord's IP ban, in the async context of the
   * request that got it (the sandbox charges it to that request's guild).
   */
  onInvalid?: () => void
  /** Told once a 10 minute window reaches half the invalid request limit, and when it hits it */
  onWarning?: (message: string) => void
  /** Checked before every request is queued; a rejection is the request's error (the sandbox uses it). */
  guard?: (method: string, path: string, body?: unknown) => void | Promise<void>

  /** Milliseconds one attempt may take before it counts as failed. */
  timeout = 15_000

  constructor(token: string, api = "https://discord.com/api/v10") {
    this.token = token
    this.api = api
  }

  /** Remembers when a bucket opens again, dropping buckets that already have once the map grows. */
  private block(key: string, until: number): void {
    this.buckets.set(key, until)
    // keys of one-off routes (interaction and webhook tokens) would otherwise stay forever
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
    // control characters are dropped by the URL parser before it resolves dot segments, so ".\t." would
    // become ".." after the check; encoded slashes and backslashes could be decoded by a proxy
    if (hasControl(path) || /[#\\]|%2f|%5c|\?.*\/|(^|\/)(\.|%2e){1,2}(\/|\?|$)/i.test(path))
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

  /** The queue a request waits in: its bucket's, once Discord named it, else its route's own. */
  private queueKey(route: string, path: string): string {
    const hash = this.hashes.get(route)
    if (!hash) return route
    // used again: kept, while one-off routes (interaction tokens) are the ones forgotten
    this.hashes.delete(route)
    this.hashes.set(route, hash)
    return `${hash} ${majorOf(path)}`
  }

  /** 401, 403 and 429 answers so far in the current 10 minutes */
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

  /** Waits for a place within the global limit; interaction callbacks are not bound by it. */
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
    // requests queued before the hash was known still wait in the route's own queue: the bucket's
    // queue goes after them, so both never drain the one bucket at once
    const early = key === route ? undefined : this.queues.get(route)
    if (early) {
      const before = previous
      previous = Promise.allSettled([before, early])
    }
    const next = previous.then(
      () => this.send<T>(key, method, path, body, headers, files, 0),
      () => this.send<T>(key, method, path, body, headers, files, 0),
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
  ): Promise<T> {
    if (this.invalidRequests >= this.invalidLimit) {
      const wait = Math.ceil((this.invalid.start + INVALID_WINDOW - Date.now()) / 1000)
      throw new DiscordAPIError(
        0,
        `paused: ${this.invalidRequests} refused requests in 10 minutes, close to Discord's IP ban; resuming in ${wait}s`,
      )
    }
    // the bucket learned since this request was queued, if any, besides the queue it waits in
    const current = this.queueKey(routeKey(method, path), path)
    const waitUntil = Math.max(this.globalUntil, this.buckets.get(key) ?? 0, this.buckets.get(current) ?? 0)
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
        // an upload takes as long as its bytes do: allow for a slow link, about 50 KB a second
        timeout += blob.size / 50
        form.append(`files[${i}]`, blob, f.name)
      })
      payload = form
    }
    const retry = async (why: string): Promise<T> => {
      if (!IDEMPOTENT.has(method) || attempt >= RETRIES) throw new DiscordAPIError(0, why)
      await sleep(250 * 2 ** attempt + Math.random() * 250)
      return this.send(key, method, path, body, headers, files, attempt + 1)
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
        // a stalled connection would otherwise hold up every later request on this route
        signal: AbortSignal.timeout(timeout),
      })
    } catch (e) {
      return retry(failure(e, timeout))
    }

    // the bucket Discord says this route is in: later requests of every route in it queue together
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
      // a shared limit is the resource's own (a busy channel), and does not count against the bot
      if (scope !== "shared") this.countInvalid()
      const ms = (data.retry_after ?? (Number(res.headers.get("retry-after")) || 1)) * 1000
      const global = data.global === true || scope === "global"
      if (global) this.globalUntil = Date.now() + ms
      else this.block(bucket, Date.now() + ms)
      this.onRateLimit?.({ method, path, route, bucket: hash, retryAfter: ms, global, scope })
      if (attempt >= 3) throw new DiscordAPIError(429, "Too many requests")
      await sleep(ms)
      return this.send(key, method, path, body, headers, files, attempt + 1)
    }

    if (TRANSIENT.has(res.status) && IDEMPOTENT.has(method) && attempt < RETRIES) {
      await res.body?.cancel().catch(() => {})
      return retry(`${res.status}`)
    }

    // the body can still time out or break off after the headers came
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
