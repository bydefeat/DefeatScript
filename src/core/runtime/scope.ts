import type { Value } from "@/core/runtime/value"

export class Scope {
  private readonly vars = new Map<string, Value>()

  readonly parent?: Scope
  /** Holds only its own locals: a new variable set through it lands in its parent */
  private readonly transparent: boolean

  constructor(parent?: Scope, transparent = false) {
    this.parent = parent
    this.transparent = transparent && parent !== undefined
  }

  snapshot(): Scope {
    const copy = new Scope()
    const chain: Scope[] = []
    for (let s: Scope | undefined = this; s; s = s.parent) chain.unshift(s)
    for (const s of chain) for (const [k, v] of s.vars) copy.vars.set(k, v)
    return copy
  }

  get(name: string): Value | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      if (s.vars.has(name)) return s.vars.get(name)
    }
    return undefined
  }

  has(name: string): boolean {
    for (let s: Scope | undefined = this; s; s = s.parent) if (s.vars.has(name)) return true
    return false
  }

  delete(name: string): boolean {
    for (let s: Scope | undefined = this; s; s = s.parent) if (s.vars.delete(name)) return true
    return false
  }

  set(name: string, value: Value): void {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      if (s.vars.has(name)) {
        s.vars.set(name, value)
        return
      }
    }
    let target: Scope = this
    while (target.transparent && target.parent) target = target.parent
    target.vars.set(name, value)
  }

  /** Defines a variable in this scope itself, hiding one of the same name further out (parameters). */
  local(name: string, value: Value): void {
    this.vars.set(name, value)
  }

  /**
   * A scope for one event's parameters (local()), over this one: everything else a handler sets
   * goes to this scope, as if it ran here, while two events that overlap keep their own parameters.
   */
  frame(): Scope {
    return new Scope(this, true)
  }

  child(): Scope {
    return new Scope(this)
  }
}
