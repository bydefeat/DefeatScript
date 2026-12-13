import type { Ctx, MaybePromise, Result, Signal } from "@/core/runtime/run"
import type { Value } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

export type ArgKind = "string" | "number" | "bool" | "any" | "array" | "expr" | "lazy" | "lazyExpr"

export type Lazy = () => MaybePromise<Result>
export type LazyExpr = () => MaybePromise<boolean | Signal>

interface KindType {
  string: string
  number: number
  bool: boolean
  any: Value
  array: readonly Value[]
  expr: boolean
  lazy: Lazy
  lazyExpr: LazyExpr
}

export class Arg<K extends ArgKind = ArgKind, O extends boolean = boolean, R extends boolean = boolean> {
  readonly kind: K
  readonly isOptional: O
  readonly isRest: R

  constructor(kind: K, isOptional: O, isRest: R) {
    this.kind = kind
    this.isOptional = isOptional
    this.isRest = isRest
  }

  optional(): Arg<K, true, R> {
    return new Arg(this.kind, true, this.isRest)
  }

  rest(): Arg<K, O, true> {
    return new Arg(this.kind, this.isOptional, true)
  }
}

const make = <K extends ArgKind>(kind: K) => new Arg<K, false, false>(kind, false, false)

export const arg = {
  string: () => make("string"),
  number: () => make("number"),
  bool: () => make("bool"),
  any: () => make("any"),
  array: () => make("array"),
  expr: () => make("expr"),
  lazy: () => make("lazy"),
  lazyExpr: () => make("lazyExpr"),
}

type ArgValue<A> =
  A extends Arg<infer K, infer O, infer R>
    ? R extends true
      ? KindType[K][]
      : O extends true
        ? KindType[K] | undefined
        : KindType[K]
    : never

export type ArgValues<A extends readonly Arg[]> = { -readonly [I in keyof A]: ArgValue<A[I]> }

export type Tier = "safe" | "unsafe"

export interface FunctionSpec<A extends readonly Arg[]> {
  name: string
  description?: string
  tier?: Tier
  ignoreArgs?: boolean
  args?: A
  run(ctx: Ctx, ...args: ArgValues<A>): MaybePromise<Result | undefined | void>
}

export interface FunctionDef {
  name: string
  description?: string
  tier?: Tier
  ignoreArgs?: boolean
  args?: readonly Arg[]
  run(ctx: Ctx, ...args: unknown[]): MaybePromise<Result | undefined | void>
}

export function defineFunction<const A extends readonly Arg[] = []>(spec: FunctionSpec<A>): FunctionDef {
  if (!/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(spec.name)) throw new DefeatError(`Invalid function name "${spec.name}"`)
  const args = spec.args ?? []
  args.forEach((a, i) => {
    if (a.isRest && i !== args.length - 1) throw new DefeatError(`${spec.name}: only the last argument can be rest`)
    const prev = args[i - 1]
    if (prev?.isOptional && !a.isOptional && !a.isRest) {
      throw new DefeatError(`${spec.name}: a required argument cannot follow an optional one`)
    }
  })
  return spec as FunctionDef
}

export interface Module {
  name: string
  functions: FunctionDef[]
}

export const defineModule = (module: Module): Module => module

export class Registry {
  private readonly fns = new Map<string, FunctionDef>()

  constructor(...items: (FunctionDef | Module)[]) {
    this.add(...items)
  }

  add(...items: (FunctionDef | Module)[]): this {
    for (const item of items) {
      for (const fn of "functions" in item ? item.functions : [item]) {
        if (this.fns.has(fn.name)) throw new DefeatError(`Function ${fn.name} is already defined`)
        this.fns.set(fn.name, fn)
      }
    }
    return this
  }

  get(name: string): FunctionDef | undefined {
    return this.fns.get(name)
  }

  names(): IterableIterator<string> {
    return this.fns.keys()
  }
}
