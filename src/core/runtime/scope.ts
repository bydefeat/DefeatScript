import type { Value } from "@/core/runtime/value"

export class Scope {
  private readonly vars = new Map<string, Value>()

  readonly parent?: Scope

  constructor(parent?: Scope) {
    this.parent = parent
  }

  get(name: string): Value | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      if (s.vars.has(name)) return s.vars.get(name)
    }
    return undefined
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
