import { defaultNet, type NetPolicy } from "@/core/net"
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

/** What a context shares with the contexts forked from it. */
export interface CtxEnv {
  /** Timers and sockets scripts start, so their owner can stop them all. */
  resources: Resources
  /** Receives errors from detached code ($async, timers, socket events) that has no caller to throw to. */
  onError?: (error: unknown) => void
  /** What scripts may reach over the network. */
  net: NetPolicy
  /** Ends this run and everything it started, when the owner (a client) goes away. */
  cancel?: AbortSignal
  /** Milliseconds one run may take; detached code gets the same budget again for every run of it. */
  timeout?: number
}

/** `cancel`, ended early after `timeout` milliseconds when there is one. */
const deadline = (cancel?: AbortSignal, timeout?: number): AbortSignal | undefined => {
  if (!timeout) return cancel
  const t = AbortSignal.timeout(timeout)
  return cancel ? AbortSignal.any([cancel, t]) : t
}

export class Ctx {
  steps = 0
  depth = 0
  readonly started = performance.now()
  readonly functions = new Map<string, LocalFunction>()
  scope: Scope
  readonly limits: Limits
  readonly data: Record<string, unknown>
  readonly env: CtxEnv

  constructor(scope: Scope, limits: Limits, data: Record<string, unknown> = {}, env: Partial<CtxEnv> = {}) {
    this.scope = scope
    this.limits = limits
    this.data = data
    this.env = { ...env, resources: env.resources ?? globalResources, net: env.net ?? defaultNet }
  }

  get resources(): Resources {
    return this.env.resources
  }

  /** @deprecated use resources */
  get timers(): Resources {
    return this.env.resources
  }

  get onError(): ((error: unknown) => void) | undefined {
    return this.env.onError
  }

  /**
   * A context for code that runs detached from this one ($async, $setTimeout, $setInterval, $wsOn):
   * its own step counter, depth, control flow state and time budget, bound to the scope that is
   * current right now. Without it the detached code would read and write whichever scope the caller
   * happened to be in (a $loop body, a local function) by the time it ran, and an interval would die
   * with the deadline of the run that started it.
   */
  fork(): Ctx {
    const limits = { ...this.limits, signal: deadline(this.env.cancel, this.env.timeout) }
    const c = new Ctx(this.scope, limits, this.data, this.env)
    for (const [k, v] of this.functions) c.functions.set(k, v)
    return c
  }

  /** Whether the owner went away, as opposed to this run running out of time. */
  get cancelled(): boolean {
    return this.env.cancel?.aborted ?? false
  }

  step(span?: Span): void {
    if (++this.steps > this.limits.maxSteps) {
      throw new DefeatError(`Step limit of ${this.limits.maxSteps} exceeded`, span)
    }
    if (this.limits.signal?.aborted) throw new DefeatError("Run aborted", span)
  }
}

type Timer = ReturnType<typeof setTimeout>

/** Named and unnamed timers and the sockets started by scripts, owned by whoever runs them so they can all be stopped. */
export class Resources {
  readonly named = { timeout: new Map<string, Timer>(), interval: new Map<string, Timer>() }
  readonly all = new Set<Timer>()
  readonly sockets = new Map<string, WebSocket>()

  clear(kind: "timeout" | "interval", name?: string, id?: Timer): boolean {
    const timer = name ? this.named[kind].get(name) : id
    if (timer === undefined) return false
    clearTimeout(timer)
    this.all.delete(timer)
    if (name) this.named[kind].delete(name)
    return true
  }

  /** A socket id nobody can guess, so one script cannot reach another's socket by counting. */
  addSocket(ws: WebSocket): string {
    const id = `ws_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
    this.sockets.set(id, ws)
    ws.addEventListener("close", () => this.sockets.delete(id))
    return id
  }

  clearAll(): void {
    for (const t of this.all) clearTimeout(t)
    this.all.clear()
    this.named.timeout.clear()
    this.named.interval.clear()
    for (const ws of this.sockets.values()) ws.close()
    this.sockets.clear()
  }
}

/** @deprecated renamed to Resources */
export const Timers = Resources
/** @deprecated renamed to Resources */
export type Timers = Resources

const globalResources = new Resources()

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
  /** Where timers and sockets register, defaults to one process wide registry. */
  resources?: Resources
  /** @deprecated use resources */
  timers?: Resources
  /** Receives errors from detached code ($async, timers, socket events) that has no caller to throw to. */
  onError?: (error: unknown) => void
  /** What scripts may reach over the network, by default only public hosts. */
  net?: Partial<NetPolicy>
  /** Milliseconds the run may take. `signal` still ends it, and everything it started, at any time. */
  timeout?: number
}

export function run(program: Program, options: RunOptions = {}): MaybePromise<string | null> {
  const ctx = new Ctx(
    options.scope ?? new Scope(),
    {
      maxSteps: options.maxSteps ?? 100_000,
      maxDepth: options.maxDepth ?? 100,
      signal: deadline(options.signal, options.timeout),
    },
    options.data,
    {
      resources: options.resources ?? options.timers,
      onError: options.onError,
      net: { ...defaultNet, ...options.net },
      cancel: options.signal,
      timeout: options.timeout,
    },
  )
  return then(program.code(ctx), (r) => {
    if (!(r instanceof Signal)) return stringify(r)
    if (r.type === "stop") return null
    return r.type === "return" ? stringify(r.value) : ""
  })
}
