import { lookup } from "node:dns/promises"
import http from "node:http"
import { isIP, type LookupFunction } from "node:net"
import { Readable } from "node:stream"
import zlib from "node:zlib"
import { DefeatError } from "@/core/syntax/ast"

/** What scripts may reach over the network. */
export interface NetPolicy {
  /** Allow loopback, private, link-local and other non-public addresses (cloud metadata, the host's own services). */
  allowPrivate: boolean
  /** Largest response body a script may read, in bytes. */
  maxBytes: number
  /** How long one request may take, in milliseconds. */
  timeout: number
}

export const defaultNet: NetPolicy = { allowPrivate: false, maxBytes: 25 * 1024 * 1024, timeout: 30_000 }

const v4 = (ip: string): number[] => ip.split(".").map(Number)

const privateV4 = (ip: string): boolean => {
  const [a = 0, b = 0, c = 0] = v4(ip)
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) || // documentation
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  )
}

/** The 8 groups of an IPv6 address, an embedded IPv4 tail expanded into the last two. */
const groups = (ip: string): number[] => {
  let text = ip.toLowerCase().split("%")[0] as string
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (tail) {
    const [a = 0, b = 0, c = 0, d = 0] = v4(tail[1] as string)
    text = `${text.slice(0, -(tail[1] as string).length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head = "", rest] = text.split("::")
  const left = head ? head.split(":") : []
  const right = rest ? rest.split(":") : []
  const fill = rest === undefined ? [] : Array(8 - left.length - right.length).fill("0")
  return [...left, ...fill, ...right].map((g) => Number.parseInt(g || "0", 16))
}

const privateV6 = (ip: string): boolean => {
  const g = groups(ip)
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0, g7 = 0] = g
  const embedded = () => `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`
  if (g.slice(0, 7).every((x) => x === 0)) return g7 <= 1 // :: and ::1
  if (g.slice(0, 5).every((x) => x === 0) && (g5 === 0xffff || g5 === 0)) return privateV4(embedded()) // ::ffff:a.b.c.d
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g5 === 0) return privateV4(embedded()) // ::ffff:0:a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && g[2] === 1) return true // local-use NAT64 (64:ff9b:1::/48)
  if (g0 === 0x64 && g1 === 0xff9b) return privateV4(embedded()) // NAT64
  if (g0 === 0x2002) return privateV4(`${g1 >> 8}.${g1 & 255}.${(g[2] ?? 0) >> 8}.${(g[2] ?? 0) & 255}`) // 6to4
  return (
    (g0 & 0xfe00) === 0xfc00 || // unique local
    (g0 & 0xffc0) === 0xfe80 || // link-local
    (g0 & 0xffc0) === 0xfec0 || // site-local (deprecated, still routed internally)
    (g0 & 0xff00) === 0xff00 || // multicast
    (g0 === 0x2001 && g1 === 0xdb8) // documentation
  )
}

/** Whether an IP address is anything but a public unicast address. */
export const isPrivateAddress = (ip: string): boolean => {
  const kind = isIP(ip)
  if (kind === 4) return privateV4(ip)
  if (kind === 6) return privateV6(ip)
  return true
}

/** How host names are resolved; replaced in tests. */
export const resolver = {
  lookup: async (host: string): Promise<{ address: string; family: number }[]> =>
    lookup(host, { all: true, verbatim: true }),
}

/** Rejects once signal aborts, so a hung resolver cannot outlast the request's timeout. */
const abortable = <T>(p: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

interface Checked {
  url: URL
  /** The public address the host name resolved to, when it was resolved */
  address?: { address: string; family: number }
}

async function check(
  text: string,
  policy: NetPolicy,
  protocols: readonly string[],
  signal?: AbortSignal,
): Promise<Checked> {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new DefeatError(`Invalid URL "${text}"`)
  }
  if (!protocols.includes(url.protocol))
    throw new DefeatError(`Only ${protocols.map((p) => p.slice(0, -1)).join(", ")} URLs are allowed, got "${text}"`)
  if (policy.allowPrivate) return { url }
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host)) {
    if (isPrivateAddress(host))
      throw new DefeatError(`${host} is a private or local address, scripts may only reach public hosts`)
    return { url }
  }
  let addresses: { address: string; family: number }[]
  try {
    addresses = await abortable(resolver.lookup(host), signal)
  } catch (e) {
    if (signal?.aborted) throw e
    // not a DefeatError: a host that does not resolve is down, not refused by the policy
    throw new Error(`Could not resolve ${host}`)
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address)))
    throw new DefeatError(`${host} is a private or local address, scripts may only reach public hosts`)
  return { url, address: addresses[0] }
}

/**
 * Parses a URL a script asked for and checks it against the policy: only the given protocols, and
 * unless private addresses are allowed, every address the host name resolves to must be public.
 * guardedFetch connects plain http to the very address checked here, so a host that changes its
 * answer in between (DNS rebinding) cannot reach an internal http service such as cloud metadata;
 * over https a rebound host fails certificate validation. $ws resolves again, so it takes plain ws:
 * only to IP addresses.
 */
export async function checkUrl(
  text: string,
  policy: NetPolicy,
  protocols: readonly string[] = ["http:", "https:"],
  signal?: AbortSignal,
): Promise<URL> {
  return (await check(text, policy, protocols, signal)).url
}

/** An HTTP proxy from the environment resolves host names itself: pinning an address would bypass it. */
const proxied = () => {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
  return !!(env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy)
}

const DECODERS: Record<string, () => NodeJS.ReadWriteStream> = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
}

/**
 * fetch() over plain http to one given address, whatever the host name resolves to now. The request
 * keeps its Host header, and the response comes back as fetch would give it, decompressed.
 */
export async function pinnedHttp(
  url: URL,
  address: { address: string; family: number },
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase()
  // a Request turns any body fetch takes (text, form data, bytes) into bytes and its Content-Type
  const normalized =
    init.body === undefined || init.body === null
      ? undefined
      : new Request(url, { method: "POST", body: init.body, headers: init.headers })
  const headers = new Headers(normalized?.headers ?? init.headers)
  const blob = normalized ? await normalized.blob() : undefined
  const body = blob ? new Uint8Array(await blob.arrayBuffer()) : undefined
  // Bun keeps a body's default Content-Type on the blob, not on the Request's headers
  if (blob?.type && !headers.has("content-type")) headers.set("content-type", blob.type)
  // framing is ours to set: a script's Transfer-Encoding or Content-Length next to the real body
  // would make a request that one server reads as two
  for (const name of ["transfer-encoding", "content-length", "connection", "upgrade", "te", "trailer"])
    headers.delete(name)
  if (body) headers.set("content-length", String(body.length))
  if (!headers.has("accept-encoding")) headers.set("accept-encoding", "gzip, deflate, br")
  return new Promise<Response>((resolve, reject) => {
    const req = http.request(
      {
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: Number(url.port) || 80,
        path: url.pathname + url.search,
        method,
        headers: Object.fromEntries(headers),
        signal,
        // no pooled sockets: the pool is keyed by host and port, and could hand over a connection to another address
        agent: false,
        lookup: ((_host, options, done) =>
          options?.all
            ? done(null, [address])
            : (done as (e: null, a: string, f: number) => void)(
                null,
                address.address,
                address.family,
              )) as LookupFunction,
      },
      (res) => {
        // runs in node:http's event, not in this promise: a throw here would crash the process
        try {
          respond(res)
        } catch (e) {
          res.destroy()
          reject(e)
        }
      },
    )
    const respond = (res: http.IncomingMessage) => {
      const out = new Headers()
      for (const [name, value] of Object.entries(res.headers))
        for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) out.append(name, v)
      const status = res.statusCode ?? 502
      // fetch's Response takes 200-599 only; anything else is not a reply this can pass on
      if (status < 200 || status > 599) throw new DefeatError(`Invalid HTTP status ${status} from ${url.host}`)
      const empty = method === "HEAD" || status === 204 || status === 304
      let stream: Readable = res
      const decode = DECODERS[String(res.headers["content-encoding"] ?? "").toLowerCase()]
      if (decode && !empty) {
        stream = res.pipe(decode() as unknown as NodeJS.WritableStream) as unknown as Readable
        res.on("error", (e) => stream.destroy(e))
        out.delete("content-encoding")
        out.delete("content-length")
      }
      if (empty) res.resume()
      resolve(
        new Response(empty ? null : (Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>), {
          status,
          statusText: res.statusMessage,
          headers: out,
        }),
      )
    }
    req.on("error", reject)
    req.end(body)
  })
}

/** Headers that carry credentials for one origin: dropped when a redirect leads to another. */
const CREDENTIALS = ["authorization", "cookie", "proxy-authorization"]

const REDIRECTS = 5

/**
 * fetch() for URLs scripts give: checks every hop of a redirect, not only the first URL, and gives up
 * after the policy's timeout or the caller's signal.
 */
export async function guardedFetch(
  text: string,
  init: RequestInit,
  policy: NetPolicy,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(policy.timeout)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let target = await check(text, policy, ["http:", "https:"], combined)
  let options: RequestInit = { ...init, signal: combined, redirect: "manual" }
  for (let hop = 0; ; hop++) {
    const res =
      target.address && target.url.protocol === "http:" && !proxied()
        ? await pinnedHttp(target.url, target.address, options, combined)
        : await fetch(target.url, options)
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null
    if (!location) return res
    // the redirect's own body is never read: let its connection go
    await res.body?.cancel().catch(() => {})
    if (hop >= REDIRECTS) throw new DefeatError(`Too many redirects fetching ${text}`)
    const from = target.url
    target = await check(new URL(location, from).href, policy, ["http:", "https:"], combined)
    const headers = new Headers(options.headers)
    if (target.url.origin !== from.origin) for (const name of CREDENTIALS) headers.delete(name)
    // a 303, or a 301/302 after POST, turns into a GET without a body, like browsers do
    if (
      res.status === 303 ||
      ((res.status === 301 || res.status === 302) && options.method?.toUpperCase() === "POST")
    ) {
      for (const name of ["content-type", "content-length", "content-encoding"]) headers.delete(name)
      options = { ...options, method: "GET", body: undefined }
    }
    options = { ...options, headers }
  }
}

/** A response body, refused once it grows past maxBytes instead of filling memory. */
export async function readBody(res: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(res.headers.get("content-length"))
  if (declared > maxBytes) throw new DefeatError(`Response of ${declared} bytes is over the limit of ${maxBytes}`)
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new DefeatError(`Response is over the limit of ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}
