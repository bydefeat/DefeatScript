import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from "node:worker_threads"
import { boundedReplace, MAX_STRING, replaceBounded, TOO_LONG, tooLong } from "@/core/stdlib/limits"
import { DefeatError } from "@/core/syntax/ast"

export const MAX_PATTERN = 2000

export function nestedQuantifier(pattern: string): boolean {
  const groups: boolean[] = []
  let prev: "start" | "atom" | "group" | "quant" = "start"
  let closedRepeats = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === "\\") {
      i++
      prev = "atom"
      continue
    }
    if (c === "[") {
      for (i++; i < pattern.length && pattern[i] !== "]"; i++) if (pattern[i] === "\\") i++
      prev = "atom"
      continue
    }
    if (c === "(") {
      groups.push(false)
      if (pattern[i + 1] === "?") {
        i++
        if (pattern[i + 1] === "<" && pattern[i + 2] !== "=" && pattern[i + 2] !== "!") {
          const end = pattern.indexOf(">", i)
          if (end > 0) i = end
        } else i++
      }
      prev = "start"
      continue
    }
    if (c === ")") {
      closedRepeats = groups.pop() ?? false
      if (closedRepeats && groups.length) groups[groups.length - 1] = true
      prev = "group"
      continue
    }
    let unbounded = c === "*" || c === "+"
    let quantifier = unbounded || c === "?"
    if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i))
      if (m) {
        quantifier = true
        unbounded = m[2] !== undefined && (m[3] === "" || Number(m[3]) > 10)
        i += m[0].length - 1
      }
    }
    if (quantifier && prev !== "quant" && prev !== "start") {
      if (unbounded && prev === "group" && closedRepeats) return true
      if (unbounded && groups.length) groups[groups.length - 1] = true
      prev = "quant"
      continue
    }
    if (c === "|") {
      prev = "start"
      continue
    }
    prev = "atom"
  }
  return false
}

const cache = new Map<string, RegExp>()

export function compileRegex(pattern: string, flags = "", guard = false): RegExp {
  const key = `${flags}/${pattern}`
  const hit = cache.get(key)
  if (hit && !guard) {
    hit.lastIndex = 0
    return hit
  }
  if (pattern.length > MAX_PATTERN)
    throw new DefeatError(`Regex pattern is ${pattern.length} characters, the limit is ${MAX_PATTERN}`)
  if (guard && nestedQuantifier(pattern))
    throw new DefeatError(
      `Regex "${pattern.slice(0, 50)}" repeats a group that itself repeats without bound, which can freeze the bot; rewrite it without the nested quantifier`,
    )
  if (hit) {
    hit.lastIndex = 0
    return hit
  }
  let regex: RegExp
  try {
    regex = new RegExp(pattern, flags)
  } catch (e) {
    throw new DefeatError(`Invalid regex: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (cache.size >= 500) cache.delete(cache.keys().next().value as string)
  cache.set(key, regex)
  return regex
}

export const regexLimits = { timeout: 250, perRun: 1000 }

interface Job {
  pattern: string
  flags: string
  text: string
  replacement: string
  amount?: number
  max: number
}

const DONE = 0
const READY = 1

const WORKER = `
const { workerData } = require("node:worker_threads")
const flag = new Int32Array(workerData.flag)
const boundedReplace = ${boundedReplace.toString()}
workerData.port.on("message", (job) => {
  let reply
  try {
    const regex = new RegExp(job.pattern, job.flags)
    const literal = !(job.amount === undefined || job.amount === null || job.amount < 0)
    reply = { value: boundedReplace(job.text, regex, job.replacement, literal, job.amount, job.max) }
  } catch (e) {
    const message = String((e && e.message) || e)
    reply = message === ${JSON.stringify(TOO_LONG)} ? { tooLong: true } : { error: message }
  }
  workerData.port.postMessage(reply)
  Atomics.store(flag, ${DONE}, 1)
  Atomics.notify(flag, ${DONE})
})
Atomics.store(flag, ${READY}, 1)
Atomics.notify(flag, ${READY})
`

interface Runner {
  worker: Worker
  port: MessagePort
  flag: Int32Array
}

const STARTUP = 5000

let runner: Runner | undefined
let workers = true

const startRunner = (): Runner | undefined => {
  if (runner) return runner
  if (!workers || typeof SharedArrayBuffer === "undefined") return undefined
  try {
    const flag = new Int32Array(new SharedArrayBuffer(8))
    const { port1, port2 } = new MessageChannel()
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { flag: flag.buffer, port: port2 },
      transferList: [port2],
    })
    worker.unref()
    port1.unref()
    worker.on("error", () => {
      if (runner?.worker === worker) runner = undefined
    })
    runner = { worker, port: port1, flag }
    return runner
  } catch {
    workers = false
    return undefined
  }
}

const canBacktrack = (pattern: string) => /[*+{?|]/.test(pattern.replace(/\\./g, ""))

const INLINE_WORK = 10_000_000

const runInline = (job: Job): string =>
  replaceBounded(
    "$replaceRegex",
    job.text,
    compileRegex(job.pattern, job.flags),
    job.replacement,
    !(job.amount === undefined || job.amount < 0),
    job.amount,
    job.max,
  )

const started = (r: Runner): boolean =>
  Atomics.load(r.flag, READY) === 1 || Atomics.wait(r.flag, READY, 0, STARTUP) !== "timed-out"

export function regexReplace(
  text: string,
  pattern: string,
  flags: string,
  replacement: string,
  amount?: number,
  budget = Number.POSITIVE_INFINITY,
  max = MAX_STRING,
): string {
  const job: Job = { pattern, flags, text, replacement, amount, max }
  const limit = Math.max(1, Math.min(regexLimits.timeout, budget))
  compileRegex(pattern, flags)
  if (!canBacktrack(pattern) && text.length * pattern.length <= INLINE_WORK) return runInline(job)
  const r = startRunner()
  if (r && !started(r)) {
    workers = false
    runner = undefined
    void r.worker.terminate()
  }
  if (!r || !workers) {
    compileRegex(pattern, flags, true)
    return runInline(job)
  }
  if (budget <= 0)
    throw new DefeatError(
      `$replaceRegex: this run has already spent its ${regexLimits.perRun} ms of regex time, the bot cannot wait longer`,
    )
  Atomics.store(r.flag, DONE, 0)
  r.port.postMessage(job)
  const state = Atomics.wait(r.flag, DONE, 0, limit)
  const reply =
    state === "timed-out"
      ? undefined
      : (receiveMessageOnPort(r.port)?.message as { value?: string; error?: string; tooLong?: boolean })
  if (!reply) {
    runner = undefined
    void r.worker.terminate()
    startRunner()
    throw new DefeatError(
      `Regex "${pattern.slice(0, 50)}" took more than ${limit} ms on this text and was stopped: it backtracks too much, rewrite it (nested quantifiers like (a+)+ or overlapping alternatives like (a|a)* are the usual cause)`,
    )
  }
  if (reply.tooLong) throw tooLong("$replaceRegex", max)
  if (reply.error !== undefined) throw new DefeatError(`Invalid regex: ${reply.error}`)
  return reply.value as string
}
