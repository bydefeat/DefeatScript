import { describe, expect, test } from "bun:test"
import { compile, DefeatError, run, Scope } from "@/core"
import { calls, registry } from "@/test/fixtures"

const exec = (source: string, options = {}) => run(compile(source, registry()), options)

describe("run", () => {
  test("text only", () => {
    expect(exec("hello")).toBe("hello")
    expect(exec("")).toBe("")
  })

  test("stays synchronous when nothing is async", () => {
    const r = exec("$sum[1;2;3] items")
    expect(r).not.toBeInstanceOf(Promise)
    expect(r).toBe("6 items")
  })

  test("goes async only when a function returns a Promise", async () => {
    const r = exec("a $wait b")
    expect(r).toBeInstanceOf(Promise)
    expect(await r).toBe("a waited b")
  })

  test("values keep their type between functions", () => {
    expect(exec("$if[$sum[1;2] == 3;yes;no]")).toBe("yes")
    expect(exec("$let[n;$sum[2;3]]$if[$get[n] > 4;big;small]")).toBe("big")
  })

  test("expressions", () => {
    expect(exec("$if[1 < 2 && (a == b || !false);T;F]")).toBe("T")
    expect(exec("$if[$upper[x] == X;T;F]")).toBe("T")
    expect(exec("$if[$get[missing];T;F]")).toBe("F")
    expect(exec('$if[$upper[a b] == "A B";T;F]')).toBe("T")
    expect(exec("$if[$upper[hello world] == HELLO WORLD;T;F]")).toBe("T")
  })

  test("lazy arguments run only the chosen branch", () => {
    calls.length = 0
    expect(exec("$if[true;$track[yes];$track[no]]")).toBe("yes")
    expect(calls).toEqual(["yes"])
  })

  test("&& and || short-circuit", () => {
    calls.length = 0
    exec("$if[false && $track[a];x] $if[true || $track[b];x]")
    expect(calls).toEqual([])
  })

  test("block scope updates outer variables and hides new ones", async () => {
    expect(await exec("$let[i;0]$loop[3;$let[i;$sum[$get[i];1]]$let[tmp;1]]$get[i]|$get[tmp]")).toBe("3|")
  })

  test("break and return travel up without exceptions", async () => {
    expect(await exec("$let[i;0]$loop[5;$let[i;$sum[$get[i];1]]$if[$get[i] == 3;$break;$get[i]]]")).toBe("12")
    expect(await exec("$loop[5;x$break y]done")).toBe("done")
    expect(exec("a$return[b]c")).toBe("b")
  })

  test("$stop gives null", () => {
    expect(exec("a $stop b")).toBeNull()
  })

  test("negated call drops its output", () => {
    expect(exec("$!sum[1;2]ok")).toBe("ok")
  })

  test("property access", () => {
    expect(exec("$user.name/$user.roles.top/$user.nope/$user.name.x")).toBe("vani/admin//")
    expect(exec("$user")).toBe('{"name":"vani","roles":{"top":"admin"}}')
  })

  test("errors carry the function name and position", () => {
    expect(() => exec("ab\n $boom")).toThrow(new DefeatError("$boom: kaboom (at 2:2)"))
  })

  test("silent call stops quietly on error", () => {
    expect(exec("a $#boom b")).toBeNull()
  })

  test("argument type errors at run time", () => {
    expect(() => exec("$sum[$upper[x]]")).toThrow('$sum expects a number for argument 1, got "X"')
  })

  test("step limit stops runaway loops", async () => {
    await expect(exec("$loop[1000;$sum[1]]", { maxSteps: 50 })).rejects.toThrow("Step limit of 50 exceeded")
  })

  test("abort signal", () => {
    const controller = new AbortController()
    controller.abort()
    expect(() => exec("$sum[1]", { signal: controller.signal })).toThrow("Run aborted")
  })

  test("uses the given scope", () => {
    const scope = new Scope()
    scope.set("who", "vani")
    expect(exec("hi $get[who]", { scope })).toBe("hi vani")
  })
})
