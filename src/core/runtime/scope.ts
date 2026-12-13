import type { Value } from "@/core/runtime/value"

export class Scope {
  private readonly vars = new Map<string, Value>()

  readonly parent?: Scope

  constructor(parent?: Scope) {
    this.parent = parent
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
    this.vars.set(name, value)
  }

  child(): Scope {
    return new Scope(this)
  }
}
