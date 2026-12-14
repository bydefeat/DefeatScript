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

export const routeKey = (method: string, path: string) =>
  `${method} ${path.replace(/(?<!\/(?:channels|guilds|webhooks))\/\d{16,20}/g, "/:id")}`

export class Rest {
  private readonly token: string
  private readonly api: string
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly buckets = new Map<string, number>()
  private globalUntil = 0
  /** Checked before every request is queued; a rejection is the request's error (the sandbox uses it). */
  guard?: (method: string, path: string) => void | Promise<void>

  constructor(token: string, api = "https://discord.com/api/v10") {
    this.token = token
    this.api = api
  }

  request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    files?: FileUpload[],
  ): Promise<T> {
    if (/[#\\]|\?.*\/|(^|\/)(\.|%2e){1,2}(\/|\?|$)/i.test(path))
      return Promise.reject(new Error(`Invalid Discord API path: ${path}`))
    let guarded: void | Promise<void>
    try {
      guarded = this.guard?.(method, path)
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
    if (files?.length) {
      const form = new FormData()
      if (typeof payload === "string") form.append("payload_json", payload)
      files.forEach((f, i) => {
        form.append(`files[${i}]`, new Blob([f.data as BlobPart]), f.name)
      })
      payload = form
    }
    const res = await fetch(this.api + path, {
      method,
      headers: {
        Authorization: `Bot ${this.token}`,
        "User-Agent": "DiscordBot (https://github.com/bydefeat/DefeatScript, 0.0.0)",
        ...(typeof payload === "string" ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: payload,
    })

    const remaining = res.headers.get("x-ratelimit-remaining")
    const resetAfter = res.headers.get("x-ratelimit-reset-after")
    if (remaining !== null && resetAfter !== null && Number(remaining) <= 0)
      this.buckets.set(key, Date.now() + Number(resetAfter) * 1000)

    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retry_after?: number; global?: boolean }
      const ms = (data.retry_after ?? 1) * 1000
      if (data.global) this.globalUntil = Date.now() + ms
      if (attempt >= 3) throw new DiscordAPIError(429, "Too many requests")
      await sleep(ms)
      return this.send(key, method, path, body, headers, files, attempt + 1)
    }

    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string; code?: number }
      throw new DiscordAPIError(res.status, data.message ?? res.statusText, data.code)
    }
    return (res.status === 204 ? undefined : await res.json()) as T
  }
}
