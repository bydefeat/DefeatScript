import { Scope } from "@/core/runtime/scope"
import { stringify, type Value } from "@/core/runtime/value"
import { DefeatError, type Span } from "@/core/syntax/ast"

export class Signal {
  readonly type: "break" | "continue" | "return" | "stop"
  readonly value: Value

  constructor(type: Signal["type"], value: Value = null) {
    this.type = type
    this.value = value
  }
}

export type Result = Value | Signal
export type MaybePromise<T> = T | Promise<T>
export type Compiled = (ctx: Ctx) => MaybePromise<Result>

export interface Limits {
  maxSteps: number
  maxDepth: number
  signal?: AbortSignal
}

export interface LocalFunction {
  params: string[]
  body: () => MaybePromise<Result>
  scope: Scope
}

export class Ctx {
  steps = 0
  depth = 0
  readonly started = performance.now()
  readonly functions = new Map<string, LocalFunction>()
  scope: Scope
  readonly limits: Limits
  readonly data: Record<string, unknown>

  readonly timers: Timers
  readonly onError?: (error: unknown) => void

  constructor(
    scope: Scope,
    limits: Limits,
    data: Record<string, unknown> = {},
    timers: Timers = globalTimers,
    onError?: (error: unknown) => void,
  ) {
    this.scope = scope
    this.limits = limits
    this.data = data
    this.timers = timers
    this.onError = onError
  }

  /**
   * A context for code that runs detached from this one ($async, $setTimeout, $setInterval, $wsOn):
   * its own step counter, depth and control flow state, bound to the scope that is current right now.
   * Without it the detached code would read and write whichever scope the caller happened to be in
   * (a $loop body, a local function) by the time it ran.
   */
  fork(): Ctx {
    const c = new Ctx(this.scope, this.limits, this.data, this.timers, this.onError)
    for (const [k, v] of this.functions) c.functions.set(k, v)
    return c
  }

  step(span?: Span): void {
    if (++this.steps > this.limits.maxSteps) {
      throw new DefeatError(`Step limit of ${this.limits.maxSteps} exceeded`, span)
    }
    if (this.limits.signal?.aborted) throw new DefeatError("Run aborted", span)
  }
}

/** Named and unnamed timers started by scripts, owned by whoever runs them so they can all be cleared. */
export class Timers {
  readonly named = { timeout: new Map<string, Timer>(), interval: new Map<string, Timer>() }
  readonly all = new Set<Timer>()

  clear(kind: "timeout" | "interval", name?: string, id?: Timer): boolean {
    const timer = name ? this.named[kind].get(name) : id
    if (timer === undefined) return false
    clearTimeout(timer)
    this.all.delete(timer)
    if (name) this.named[kind].delete(name)
    return true
  }

  clearAll(): void {
    for (const t of this.all) clearTimeout(t)
    this.all.clear()
    this.named.timeout.clear()
    this.named.interval.clear()
  }
}

type Timer = ReturnType<typeof setTimeout>
const globalTimers = new Timers()

export function then<T, U>(v: MaybePromise<T>, f: (v: T) => MaybePromise<U>): MaybePromise<U> {
  return v instanceof Promise ? v.then(f) : f(v)
}

export function repeat(step: (i: number) => MaybePromise<boolean>, i = 0): MaybePromise<void> {
  for (; ; i++) {
    const more = step(i)
    if (more instanceof Promise) return more.then((m) => (m ? repeat(step, i + 1) : undefined))
    if (!more) return
  }
}

export interface Program {
  source: string
  code: Compiled
}

export interface RunOptions extends Partial<Limits> {
  scope?: Scope
  data?: Record<string, unknown>
  /** Where $setTimeout/$setInterval register, defaults to one process wide registry. */
  timers?: Timers
  /** Receives errors from detached code ($async, timers) that has no caller to throw to. */
  onError?: (error: unknown) => void
}

export function run(program: Program, options: RunOptions = {}): MaybePromise<string | null> {
  const ctx = new Ctx(
    options.scope ?? new Scope(),
    { maxSteps: options.maxSteps ?? 100_000, maxDepth: options.maxDepth ?? 100, signal: options.signal },
    options.data,
    options.timers,
    options.onError,
  )
  return then(program.code(ctx), (r) => {
    if (!(r instanceof Signal)) return stringify(r)
    if (r.type === "stop") return null
    return r.type === "return" ? stringify(r.value) : ""
  })
}
