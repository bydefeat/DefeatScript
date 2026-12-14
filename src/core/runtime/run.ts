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
  body: (ctx?: Ctx) => MaybePromise<Result>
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

/**
 * How many calls may run inside one another at once. Each nested call takes several JavaScript stack
 * frames, and Node's stack is small: past this, a deep recursion ends with this limit's error rather
 * than the engine's stack overflow, wherever it happens to hit.
 */
export const callLimits = { frames: 500 }

/** Steps (and buffer bytes) counted for a run and the detached code it starts without waiting ($async). */
interface Budget {
  steps: number
  /** Bytes of the buffers this run holds ($bufferAlloc) */
  bytes: number
}

export class Ctx {
  /** Shared with $async forks, so a loop of $async cannot multiply the step limit. */
  private budget: Budget = { steps: 0, bytes: 0 }
  depth = 0
  /** Calls running inside one another right now, on this stack (see MAX_FRAMES) */
  frames = 0
  readonly started = performance.now()
  /**
   * When this run's time is up, checked on every step: a synchronous run never yields to the event
   * loop, so the timeout signal alone could not stop it before it finished.
   */
  deadlineAt = Number.POSITIVE_INFINITY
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
    if (this.env.timeout) this.deadlineAt = this.started + this.env.timeout
  }

  get steps(): number {
    return this.budget.steps
  }

  /**
   * Takes `bytes` more (or, negative, gives them back) from what this run and its $async code may hold
   * in buffers at once, or throws a DefeatError naming `what` when that would pass `limit`.
   */
  reserveBytes(bytes: number, limit: number, what: string): void {
    const next = this.budget.bytes + bytes
    if (bytes > 0 && next > limit)
      throw new DefeatError(`${what}: this run would hold ${next} bytes of buffers, over the limit of ${limit}`)
    this.budget.bytes = Math.max(0, next)
  }

  /** Milliseconds left before this run's deadline (Infinity without a timeout). */
  remaining(): number {
    return this.deadlineAt - performance.now()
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
   * A context for code that runs apart from this one ($async, $setTimeout, $setInterval, $wsOn, a
   * page of $paginate): its own step counter, control flow state and time budget, bound to the scope
   * that is current right now. Without it the detached code would read and write whichever scope the
   * caller happened to be in (a $loop body, a local function) by the time it ran, and an interval would
   * die with the deadline of the run that started it.
   *
   * It starts at this context's call depth and frame count: code a fork runs right away, inside the
   * caller's own call, must not get a fresh maxDepth and callLimits.frames, or a recursion through it
   * would never end before the engine's stack overflows. `detached` starts them at 0, for code that
   * runs later from an empty stack (a timer, a socket event).
   */
  fork(options: { scope?: Scope; shareSteps?: boolean; data?: Record<string, unknown>; detached?: boolean } = {}): Ctx {
    const limits = { ...this.limits, signal: deadline(this.env.cancel, this.env.timeout) }
    const c = new Ctx(options.scope ?? this.scope, limits, options.data ?? this.data, this.env)
    if (!options.detached) {
      c.depth = this.depth
      c.frames = this.frames
    }
    for (const [k, v] of this.functions) c.functions.set(k, v)
    // code started without waiting runs right after its caller, before any timer could fire: it
    // takes its steps from the same budget, or a loop of $async would freeze the bot a step limit
    // at a time
    if (options.shareSteps) c.budget = this.budget
    return c
  }

  /** Whether the owner went away, as opposed to this run running out of time. */
  get cancelled(): boolean {
    return this.env.cancel?.aborted ?? false
  }

  step(span?: Span): void {
    if (++this.budget.steps > this.limits.maxSteps) {
      throw new DefeatError(`Step limit of ${this.limits.maxSteps} exceeded`, span)
    }
    if (this.limits.signal?.aborted) throw new DefeatError("Run aborted", span)
    if (performance.now() > this.deadlineAt)
      throw new DefeatError(`Run aborted: over its time limit of ${this.env.timeout} ms`, span)
  }
}

type Timer = ReturnType<typeof setTimeout>

/** Named and unnamed timers and the sockets started by scripts, owned by whoever runs them so they can all be stopped. */
export class Resources {
  /**
   * How many timers, sockets and collectors one owner (a client, a sandboxed guild) may have running at
   * once, how much detached code may be waiting at once (`pending`: $async code still running, $wait
   * still waiting), and how many $wsOn listeners one socket takes (`listeners`).
   */
  static limits = { timers: 1000, sockets: 50, collectors: 100, pending: 1000, listeners: 50 }
  readonly named = { timeout: new Map<string, Timer>(), interval: new Map<string, Timer>() }
  readonly all = new Set<Timer>()
  readonly sockets = new Map<string, WebSocket>()
  /** Sockets being opened ($ws still checking the address): they hold a place under limits.sockets */
  connecting = 0
  /** $async code still running and $wait still waiting, under limits.pending */
  pending = 0
  /** Running collectors by ID, each with what stops it without running its end code */
  readonly collectors = new Map<string, (reason?: string) => void>()

  clear(kind: "timeout" | "interval", name?: string, id?: Timer): boolean {
    const timer = name ? this.named[kind].get(name) : id
    if (timer === undefined) return false
    clearTimeout(timer)
    this.all.delete(timer)
    if (name) this.named[kind].delete(name)
    return true
  }

  /**
   * Counts one more piece of pending code (see limits.pending), or throws a DefeatError naming `what`
   * when there are too many. Returns what gives the place back, once however often it is called.
   */
  hold(what: string): () => void {
    if (this.pending >= Resources.limits.pending)
      throw new DefeatError(
        `${what}: too much code waiting at once (limit ${Resources.limits.pending} for $async and $wait); let some finish first`,
      )
    this.pending++
    let held = true
    return () => {
      if (!held) return
      held = false
      this.pending--
    }
  }

  /** A socket id nobody can guess, so one script cannot reach another's socket by counting. */
  addSocket(ws: WebSocket): string {
    const id = `ws_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
    this.sockets.set(id, ws)
    ws.addEventListener("close", () => this.sockets.delete(id))
    return id
  }

  clearAll(): void {
    for (const stop of [...this.collectors.values()]) stop()
    this.collectors.clear()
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
