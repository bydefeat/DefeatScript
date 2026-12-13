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
  signal?: AbortSignal
}

export class Ctx {
  steps = 0
  scope: Scope
  readonly limits: Limits
  readonly data: Record<string, unknown>

  constructor(scope: Scope, limits: Limits, data: Record<string, unknown> = {}) {
    this.scope = scope
    this.limits = limits
    this.data = data
  }

  step(span: Span): void {
    if (++this.steps > this.limits.maxSteps) {
      throw new DefeatError(`Step limit of ${this.limits.maxSteps} exceeded`, span)
    }
    if (this.limits.signal?.aborted) throw new DefeatError("Run aborted", span)
  }
}

export function then<T, U>(v: MaybePromise<T>, f: (v: T) => MaybePromise<U>): MaybePromise<U> {
  return v instanceof Promise ? v.then(f) : f(v)
}

export interface Program {
  source: string
  code: Compiled
}

export interface RunOptions extends Partial<Limits> {
  scope?: Scope
  data?: Record<string, unknown>
}

export function run(program: Program, options: RunOptions = {}): MaybePromise<string | null> {
  const ctx = new Ctx(
    options.scope ?? new Scope(),
    { maxSteps: options.maxSteps ?? 100_000, signal: options.signal },
    options.data,
  )
  return then(program.code(ctx), (r) => {
    if (!(r instanceof Signal)) return stringify(r)
    if (r.type === "stop") return null
    return r.type === "return" ? stringify(r.value) : ""
  })
}
