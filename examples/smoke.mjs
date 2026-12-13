import assert from "node:assert/strict"
import * as main from "@bydefeat/defeatscript"
import { compile, Registry, run, stdlib } from "@bydefeat/defeatscript/core"

const registry = new Registry(...stdlib)
const exec = (source) => run(compile(source, registry))

assert.equal(exec("$if[$sum[1;2] == 3;ok;bad]"), "ok")
assert.equal(exec("$let[a;$array[3;1;2]]$arraySort[a] $toTitleCase[xin chào]"), "[1,2,3] Xin Chào")
assert.equal(exec('$jsonGet[{"a":[1,2]};a.1]'), "2")
assert.equal(await exec("$sha256[abc]"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
assert.equal(await exec("$wait[5ms]$base64Decode[eGluIGNow6Bv]"), "xin chào")
assert.equal(main.Registry, Registry)
assert.equal(typeof main.DefeatClient, "function")
assert.throws(
  () => new main.DefeatClient({ token: "t", commands: [{ name: "x", code: "$sendd[x]" }] }),
  /did you mean \$send/,
)
const store = await main.sqliteStore(":memory:")
store.set("k", { a: [1] }, 60_000)
assert.deepEqual(store.get("k"), { a: [1] })
store.close()
console.log("smoke ok")
