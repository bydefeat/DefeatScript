export { type CheckOptions, check } from "@/core/check"
export { type CompileOptions, compile } from "@/core/codegen"
export {
  Arg,
  type ArgKind,
  type ArgValues,
  arg,
  defineFunction,
  defineModule,
  type FunctionDef,
  type FunctionSpec,
  type Lazy,
  type Module,
  Registry,
  type Tier,
} from "@/core/define"
export {
  type Compiled,
  Ctx,
  type Limits,
  type MaybePromise,
  type Program,
  type Result,
  type RunOptions,
  run,
  Signal,
  Timers,
  then,
} from "@/core/runtime/run"
export { Scope } from "@/core/runtime/scope"
export { looseEquals, stringify, truthy, type Value } from "@/core/runtime/value"
export { stdlib } from "@/core/stdlib"
export { parseDuration } from "@/core/stdlib/time"
export type { BinaryOp, Call, Expr, Part, Span, Text } from "@/core/syntax/ast"
export { DefeatError, locate } from "@/core/syntax/ast"
export { parse, parseExpr } from "@/core/syntax/parser"
