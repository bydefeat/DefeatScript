import assert from "node:assert/strict"
import * as main from "@bydefeat/defeatscript"
import { arg, compile, defineFunction, Registry, run } from "@bydefeat/defeatscript/core"

const registry = new Registry(
  defineFunction({ name: "$sum", args: [arg.number().rest()], run: (_ctx, nums) => nums.reduce((a, b) => a + b, 0) }),
  defineFunction({
    name: "$if",
    args: [arg.expr(), arg.lazy(), arg.lazy().optional()],
    run: (_ctx, c, yes, no) => (c ? yes() : (no?.() ?? "")),
  }),
)

assert.equal(run(compile("$if[$sum[1;2] == 3;ok;bad]", registry)), "ok")
assert.equal(main.Registry, Registry)
console.log("smoke ok")
