import type { Value } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

export interface Memory {
  used: number
  limit: number
}

const sizes = new WeakMap<object, number>()

export const sizeOf = (v: Value | undefined): number => {
  if (typeof v === "string") return v.length
  if (v === null || typeof v !== "object") return 0
  const known = sizes.get(v)
  if (known !== undefined) return known
  let n = 0
  if (Array.isArray(v)) {
    n = v.length
    for (const x of v) n += sizeOf(x)
  } else for (const [k, x] of Object.entries(v)) n += k.length + 1 + sizeOf(x)
  sizes.set(v, n)
  return n
}

export class Scope {
  static memoryLimit = 64_000_000
  private readonly vars = new Map<string, Value>()
  private held = 0
  private readonly inherited = new Set<string>()

  readonly parent?: Scope
  readonly memory: Memory
  private readonly transparent: boolean

  constructor(parent?: Scope, transparent = false, memory?: Memory) {
    this.parent = parent
    this.transparent = transparent && parent !== undefined
    this.memory = memory ?? parent?.memory ?? { used: 0, limit: Scope.memoryLimit }
  }

  snapshot(): Scope {
    const copy = new Scope(undefined, false, this.memory)
    const chain: Scope[] = []
    for (let s: Scope | undefined = this; s; s = s.parent) chain.unshift(s)
    for (const s of chain)
      for (const [k, v] of s.vars) {
        copy.vars.set(k, v)
        copy.inherited.add(k)
      }
    return copy
  }

  release(): void {
    this.memory.used -= this.held
    this.held = 0
  }

  private store(name: string, value: Value): void {
    const delta = sizeOf(value) - (this.inherited.has(name) ? 0 : sizeOf(this.vars.get(name)))
    if (delta > 0 && this.memory.used + delta > this.memory.limit)
      throw new DefeatError(
        `Variable "${name}": this run would hold ${this.memory.used + delta} characters in variables, over the limit of ${this.memory.limit}`,
        undefined,
        undefined,
        { code: "limit" },
      )
    this.memory.used += delta
    this.held += delta
    this.inherited.delete(name)
    this.vars.set(name, value)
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
    for (let s: Scope | undefined = this; s; s = s.parent) {
      if (!s.vars.has(name)) continue
      const size = s.inherited.delete(name) ? 0 : sizeOf(s.vars.get(name))
      s.memory.used -= size
      s.held -= size
      return s.vars.delete(name)
    }
    return false
  }

  set(name: string, value: Value): void {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      if (s.vars.has(name)) {
        s.store(name, value)
        return
      }
    }
    let target: Scope = this
    while (target.transparent && target.parent) target = target.parent
    target.store(name, value)
  }

  local(name: string, value: Value): void {
    this.store(name, value)
  }

  frame(): Scope {
    return new Scope(this, true)
  }

  child(): Scope {
    return new Scope(this)
  }
}
