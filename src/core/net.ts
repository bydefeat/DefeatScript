import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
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
  if (g0 === 0x64 && g1 === 0xff9b) return privateV4(embedded()) // NAT64
  if (g0 === 0x2002) return privateV4(`${g1 >> 8}.${g1 & 255}.${(g[2] ?? 0) >> 8}.${(g[2] ?? 0) & 255}`) // 6to4
  return (
    (g0 & 0xfe00) === 0xfc00 || // unique local
    (g0 & 0xffc0) === 0xfe80 || // link-local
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

/**
 * Parses a URL a script asked for and checks it against the policy: only the given protocols, and
 * unless private addresses are allowed, every address the host name resolves to must be public.
 * The resolver is asked again by fetch itself, so a host that changes its answer in between (DNS
 * rebinding) can still slip through: the check stops scripts from naming internal hosts, it is not
 * a firewall.
 */
export async function checkUrl(
  text: string,
  policy: NetPolicy,
  protocols: readonly string[] = ["http:", "https:"],
): Promise<URL> {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new DefeatError(`Invalid URL "${text}"`)
  }
  if (!protocols.includes(url.protocol))
    throw new DefeatError(`Only ${protocols.map((p) => p.slice(0, -1)).join(", ")} URLs are allowed, got "${text}"`)
  if (policy.allowPrivate) return url
  const host = url.hostname.replace(/^\[|\]$/g, "")
  let addresses: string[]
  if (isIP(host)) addresses = [host]
  else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)
    } catch {
      // not a DefeatError: a host that does not resolve is down, not refused by the policy
      throw new Error(`Could not resolve ${host}`)
    }
  }
  if (!addresses.length || addresses.some(isPrivateAddress))
    throw new DefeatError(`${host} is a private or local address, scripts may only reach public hosts`)
  return url
}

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
  let url = await checkUrl(text, policy)
  let options: RequestInit = { ...init, signal: combined, redirect: "manual" }
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, options)
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null
    if (!location) return res
    if (hop >= REDIRECTS) throw new DefeatError(`Too many redirects fetching ${text}`)
    url = await checkUrl(new URL(location, url).href, policy)
    // a 303, or a 301/302 after POST, turns into a GET without a body, like browsers do
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && options.method === "POST"))
      options = { ...options, method: "GET", body: undefined }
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
