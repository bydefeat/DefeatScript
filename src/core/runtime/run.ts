import { defaultNet, type NetPolicy } from "@/core/net"
import { Scope } from "@/core/runtime/scope"
import { type TraceEvent, type TraceOptions, type TraceRun, traceRun } from "@/core/runtime/trace"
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

export interface CtxEnv {
  resources: Resources
  onError?: (error: unknown) => void
  net: NetPolicy
  cancel?: AbortSignal
  timeout?: number
  enter?: () => () => void
  trace?: (event: TraceEvent) => void
  traceRun?: TraceRun
}

const deadline = (cancel?: AbortSignal, timeout?: number): AbortSignal | undefined => {
  if (!timeout) return cancel
  const t = AbortSignal.timeout(Math.ceil(timeout))
  return cancel ? AbortSignal.any([cancel, t]) : t
}

export const callLimits = { frames: 500 }

export const limitError = (message: string, span?: Span): DefeatError =>
  new DefeatError(message, span, undefined, { code: "limit" })

const forkHooks: ((from: Ctx, to: Ctx) => void)[] = []

export const onFork = (hook: (from: Ctx, to: Ctx) => void): void => {
  forkHooks.push(hook)
}

interface Budget {
  steps: number
  bytes: number
  blocked: number
}

export class Ctx {
  private budget: Budget = { steps: 0, bytes: 0, blocked: 0 }
  depth = 0
  frames = 0
  traceParent = 0
  traceDepth = 0
  readonly started = performance.now()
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
    if (this.env.trace) this.env.traceRun ??= traceRun()
    if (this.env.timeout) this.deadlineAt = this.started + this.env.timeout
  }

  get steps(): number {
    return this.budget.steps
  }

  reserveBytes(bytes: number, limit: number, what: string): void {
    const next = this.budget.bytes + bytes
    if (bytes > 0 && next > limit)
      throw new DefeatError(`${what}: this run would hold ${next} bytes of buffers, over the limit of ${limit}`)
    this.budget.bytes = Math.max(0, next)
  }

  remaining(): number {
    return this.deadlineAt - performance.now()
  }

  blocking<T>(limit: number, fn: (left: number) => T): T {
    const started = performance.now()
    try {
      return fn(Math.min(this.remaining(), limit - this.budget.blocked))
    } finally {
      this.budget.blocked += performance.now() - started
    }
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

  fork(options: { scope?: Scope; shareSteps?: boolean; data?: Record<string, unknown>; detached?: boolean } = {}): Ctx {
    const limits = { ...this.limits, signal: deadline(this.env.cancel, this.env.timeout) }
    const c = new Ctx(options.scope ?? this.scope, limits, options.data ?? this.data, this.env)
    if (!options.detached) {
      c.depth = this.depth
      c.frames = this.frames
    }
    c.traceParent = this.traceParent
    c.traceDepth = this.traceDepth
    for (const [k, v] of this.functions) c.functions.set(k, v)
    if (options.shareSteps) c.budget = this.budget
    for (const hook of forkHooks) hook(this, c)
    return c
  }

  get cancelled(): boolean {
    return this.env.cancel?.aborted ?? false
  }

  step(span?: Span): void {
    if (++this.budget.steps > this.limits.maxSteps)
      throw limitError(`Step limit of ${this.limits.maxSteps} exceeded`, span)
    if (this.limits.signal?.aborted) throw limitError("Run aborted", span)
    if (performance.now() > this.deadlineAt)
      throw limitError(`Run aborted: over its time limit of ${this.env.timeout} ms`, span)
  }
}

type Timer = ReturnType<typeof setTimeout>

export class Resources {
  static limits = { timers: 1000, sockets: 50, collectors: 100, pending: 1000, listeners: 50 }
  readonly named = { timeout: new Map<string, Timer>(), interval: new Map<string, Timer>() }
  readonly all = new Set<Timer>()
  readonly sockets = new Map<string, WebSocket>()
  connecting = 0
  pending = 0
  readonly collectors = new Map<string, (reason?: string) => void>()

  clear(kind: "timeout" | "interval", name?: string, id?: Timer): boolean {
    const timer = name ? this.named[kind].get(name) : id
    if (timer === undefined) return false
    clearTimeout(timer)
    this.all.delete(timer)
    if (name) this.named[kind].delete(name)
    return true
  }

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
  resources?: Resources
  /** @deprecated use resources */
  timers?: Resources
  onError?: (error: unknown) => void
  net?: Partial<NetPolicy>
  timeout?: number
  memoryLimit?: number
  enter?: () => () => void
  trace?: TraceOptions
}

export function run(program: Program, options: RunOptions = {}): MaybePromise<string | null> {
  const scope = options.scope ?? new Scope()
  if (options.memoryLimit !== undefined) scope.memory.limit = options.memoryLimit
  const ctx = new Ctx(
    scope,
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
      enter: options.enter,
      trace: options.trace?.emit,
      traceRun: options.trace && traceRun(options.trace),
    },
  )
  return then(program.code(ctx), (r) => {
    if (!(r instanceof Signal)) return stringify(r)
    if (r.type === "stop") return null
    return r.type === "return" ? stringify(r.value) : ""
  })
}
