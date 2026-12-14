import type { Ctx, MaybePromise, Result, Signal } from "@/core/runtime/run"
import type { Value } from "@/core/runtime/value"
import { DefeatError } from "@/core/syntax/ast"

export type ArgKind = "string" | "number" | "bool" | "any" | "array" | "expr" | "lazy" | "lazyExpr" | "enum" | "source"

/** Runs the deferred code, on `ctx` when given (a forked context), otherwise on the caller's context. */
export type Lazy = (ctx?: Ctx) => MaybePromise<Result>
export type LazyExpr = (ctx?: Ctx) => MaybePromise<boolean | Signal>

interface KindType {
  string: string
  number: number
  bool: boolean
  any: Value
  array: readonly Value[]
  expr: boolean
  lazy: Lazy
  lazyExpr: LazyExpr
  enum: string
  source: string
}

export class Arg<K extends ArgKind = ArgKind, O extends boolean = boolean, R extends boolean = boolean> {
  readonly kind: K
  readonly isOptional: O
  readonly isRest: R
  readonly values: readonly string[] | undefined

  constructor(kind: K, isOptional: O, isRest: R, values?: readonly string[]) {
    this.kind = kind
    this.isOptional = isOptional
    this.isRest = isRest
    this.values = values
  }

  optional(): Arg<K, true, R> {
    return new Arg(this.kind, true, this.isRest, this.values)
  }

  rest(): Arg<K, O, true> {
    return new Arg(this.kind, this.isOptional, true, this.values)
  }
}

const make = <K extends ArgKind>(kind: K, values?: readonly string[]) =>
  new Arg<K, false, false>(kind, false, false, values)

export const arg = {
  string: () => make("string"),
  number: () => make("number"),
  bool: () => make("bool"),
  any: () => make("any"),
  array: () => make("array"),
  expr: () => make("expr"),
  lazy: () => make("lazy"),
  lazyExpr: () => make("lazyExpr"),
  enum: (values: readonly string[]) => make("enum", values),
  source: () => make("source"),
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

/** safe: anyone; unsafe: needs allowUnsafe (host access); admin: acts on the whole bot, refused under sandbox */
export type Tier = "safe" | "unsafe" | "admin"

export interface FunctionSpec<A extends readonly Arg[]> {
  name: string
  description?: string
  tier?: Tier
  ignoreArgs?: boolean
  brackets?: boolean
  args?: A
  run(ctx: Ctx, ...args: ArgValues<A>): MaybePromise<Result | undefined | void>
}

export interface FunctionDef {
  name: string
  description?: string
  tier?: Tier
  ignoreArgs?: boolean
  brackets?: boolean
  args?: readonly Arg[]
  run(ctx: Ctx, ...args: unknown[]): MaybePromise<Result | undefined | void>
}

export function defineFunction<const A extends readonly Arg[] = []>(spec: FunctionSpec<A>): FunctionDef {
  if (!/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(spec.name)) throw new DefeatError(`Invalid function name "${spec.name}"`)
  const args = spec.args ?? []
  args.forEach((a, i) => {
    if (a.isRest && i !== args.length - 1) throw new DefeatError(`${spec.name}: only the last argument can be rest`)
    if (a.kind === "enum" && !a.values?.length) throw new DefeatError(`${spec.name}: enum argument needs values`)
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
  private readonly modules = new Map<string, string>()

  constructor(...items: (FunctionDef | Module)[]) {
    this.add(...items)
  }

  add(...items: (FunctionDef | Module)[]): this {
    // every name is checked before any is added: a duplicate leaves the registry as it was
    const seen = new Set<string>()
    for (const item of items)
      for (const fn of "functions" in item ? item.functions : [item]) {
        if (this.fns.has(fn.name) || seen.has(fn.name)) throw new DefeatError(`Function ${fn.name} is already defined`)
        seen.add(fn.name)
      }
    for (const item of items) {
      for (const fn of "functions" in item ? item.functions : [item]) {
        this.fns.set(fn.name, fn)
        if ("functions" in item) this.modules.set(fn.name, item.name)
      }
    }
    return this
  }

  /**
   * Adds functions, replacing any with the same name, the last of them winning when the items repeat a
   * name. It cannot fail halfway, so a repeated name never leaves a function removed and not put back.
   */
  replace(...items: (FunctionDef | Module)[]): this {
    const latest = new Map<string, [FunctionDef, string | undefined]>()
    for (const item of items)
      for (const fn of "functions" in item ? item.functions : [item])
        latest.set(fn.name, [fn, "functions" in item ? item.name : undefined])
    for (const [name, [fn, module]] of latest) {
      this.fns.set(name, fn)
      if (module) this.modules.set(name, module)
      else this.modules.delete(name)
    }
    return this
  }

  get(name: string): FunctionDef | undefined {
    return this.fns.get(name)
  }

  names(): IterableIterator<string> {
    return this.fns.keys()
  }

  moduleOf(name: string): string | undefined {
    return this.modules.get(name)
  }
}
