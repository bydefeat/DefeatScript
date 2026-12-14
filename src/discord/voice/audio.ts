import { spawn } from "node:child_process"
import { createReadStream } from "node:fs"
import { resolve } from "node:path"
import { DefeatError, defaultNet, guardedFetch, type NetPolicy } from "@/core"

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

export const isOggOpus = (head: Uint8Array): boolean =>
  head.length >= 36 && ascii(head, 0, 4) === "OggS" && ascii(head, 28, 36) === "OpusHead"

const concat = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

async function* replay(head: Uint8Array, rest: AsyncIterator<Uint8Array>): AsyncGenerator<Uint8Array> {
  try {
    if (head.length) yield head
    for (let r = await rest.next(); !r.done; r = await rest.next()) yield r.value
  } finally {
    await rest.return?.()
  }
}

export async function* transcode(
  input: string | AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const file = typeof input === "string"
  const ff = spawn(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-nostdin"],
      // "file:" + an absolute path, so a path starting with "-" is never read as an ffmpeg option
      ...["-protocol_whitelist", file ? "file" : "pipe", "-i", file ? `file:${resolve(input)}` : "pipe:0"],
      ...["-vn", "-c:a", "libopus", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-f", "ogg", "pipe:1"],
    ],
    { stdio: [file ? "ignore" : "pipe", "pipe", "pipe"] },
  )
  let failure: Error | undefined
  const closed = new Promise<number | null>((resolve) => {
    ff.once("error", (e: NodeJS.ErrnoException) => {
      failure = new DefeatError(
        e.code === "ENOENT"
          ? "playing formats other than Ogg Opus needs ffmpeg on PATH (or FFMPEG_PATH)"
          : `ffmpeg failed to start: ${e.message}`,
      )
      resolve(null)
    })
    ff.once("close", resolve)
  })
  let stderr = ""
  ff.stderr?.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-500)
  })
  const kill = () => ff.kill()
  signal.addEventListener("abort", kill, { once: true })
  if (!file && ff.stdin) {
    const stdin = ff.stdin
    stdin.on("error", () => {})
    ;(async () => {
      for await (const chunk of input) {
        if (stdin.destroyed) return
        if (!stdin.write(chunk))
          await new Promise((r) => {
            stdin.once("drain", r)
            stdin.once("close", r)
          })
      }
      stdin.end()
    })().catch(() => stdin.destroy())
  }
  try {
    try {
      if (ff.stdout) for await (const chunk of ff.stdout as AsyncIterable<Uint8Array>) yield chunk
    } catch (e) {
      await closed
      throw failure ?? e
    }
    const code = await closed
    if (failure) throw failure
    if (code !== 0 && !signal.aborted) throw new DefeatError(`ffmpeg could not decode the audio: ${stderr.trim()}`)
  } finally {
    signal.removeEventListener("abort", kill)
    if (ff.exitCode === null) ff.kill()
  }
}

export const openAudio = async (
  source: string,
  signal: AbortSignal,
  net: NetPolicy = defaultNet,
): Promise<AsyncIterable<Uint8Array>> => {
  const local = !/^https?:\/\//.test(source)
  let body: AsyncIterable<Uint8Array>
  if (local) body = createReadStream(resolve(source))
  else {
    // a stream has no size to cap, but its host must be public; no timeout either, a track plays for long
    const res = await guardedFetch(source, {}, { ...net, timeout: 2 ** 31 - 1 }, signal)
    if (!res.ok || !res.body) throw new DefeatError(`could not fetch audio (HTTP ${res.status})`)
    body = res.body
  }
  const it = body[Symbol.asyncIterator]()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < 64) {
    const r = await it.next()
    if (r.done) break
    chunks.push(r.value)
    size += r.value.length
  }
  const head = concat(chunks)
  if (isOggOpus(head)) return replay(head, it)
  if (local) {
    await it.return?.()
    return transcode(source, signal)
  }
  return transcode(replay(head, it), signal)
}
