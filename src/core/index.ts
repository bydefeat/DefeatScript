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
  type LazyExpr,
  type Module,
  Registry,
  type Tier,
} from "@/core/define"
export { checkUrl, defaultNet, guardedFetch, isPrivateAddress, type NetPolicy, readBody } from "@/core/net"
export {
  type Compiled,
  Ctx,
  type CtxEnv,
  callLimits,
  type Limits,
  type MaybePromise,
  type Program,
  Resources,
  type Result,
  type RunOptions,
  run,
  Signal,
  Timers,
  then,
} from "@/core/runtime/run"
export { Scope } from "@/core/runtime/scope"
export {
  formatTrace,
  type TraceEvent,
  type TraceOptions,
  type TraceRun,
  type TraceTreeOptions,
  traceLimits,
} from "@/core/runtime/trace"
export { type JSONOptions, looseEquals, stringify, toJSON, truthy, type Value } from "@/core/runtime/value"
export { stdlib } from "@/core/stdlib"
export { regexLimits } from "@/core/stdlib/regex"
export { parseDuration } from "@/core/stdlib/time"
export type { BinaryOp, Call, Expr, Part, Span, Text } from "@/core/syntax/ast"
export { DefeatError, locate } from "@/core/syntax/ast"
export { parse, parseExpr } from "@/core/syntax/parser"
export { VERSION } from "@/core/version"
