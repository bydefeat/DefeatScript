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
  `${method} ${path.replace(/(?<!\/(?:channels|guilds|webhooks))\/\d{16,20}/g, "/:id")}`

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
  private readonly buckets = new Map<string, number>()
  private globalUntil = 0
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

  private enqueue<T>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    files?: FileUpload[],
  ): Promise<T> {
    const key = routeKey(method, path)
    const previous = this.queues.get(key) ?? Promise.resolve()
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
    const waitUntil = Math.max(this.globalUntil, this.buckets.get(key) ?? 0)
    this.buckets.delete(key)
    if (waitUntil > Date.now()) await sleep(waitUntil - Date.now())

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
          "User-Agent": "DiscordBot (https://github.com/bydefeat/DefeatScript, 0.0.0)",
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

    const remaining = res.headers.get("x-ratelimit-remaining")
    const resetAfter = res.headers.get("x-ratelimit-reset-after")
    if (remaining !== null && resetAfter !== null && Number(remaining) <= 0)
      this.block(key, Date.now() + Number(resetAfter) * 1000)

    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retry_after?: number; global?: boolean }
      const ms = (data.retry_after ?? 1) * 1000
      if (data.global) this.globalUntil = Date.now() + ms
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
