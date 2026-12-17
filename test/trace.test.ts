import { describe, expect, test } from "bun:test"
import { compile, formatTrace, Registry, run, stdlib, type TraceEvent, traceLimits } from "@/core"

const registry = new Registry(...stdlib)

const traced = async (source: string, secrets: string[] = []) => {
  const events: TraceEvent[] = []
  const output = await run(compile(source, registry), {
    maxSteps: 1e6,
    trace: { emit: (e) => events.push(e), command: "test", file: "x.ds", secrets },
  })
  return { output, events }
}

const tree = (events: TraceEvent[]) => {
  const byId = new Map(events.map((e) => [e.id, e]))
  const lines: string[] = []
  const walk = (parent: number, indent: string) => {
    for (const e of events.filter((x) => x.parent === parent).sort((a, b) => a.id - b.id)) {
      lines.push(`${indent}${e.fn}`)
      walk(e.id, `${indent}  `)
    }
  }
  walk(0, "")
  for (const e of events) expect(e.parent === 0 || byId.has(e.parent)).toBe(true)
  return lines
}

describe("trace", () => {
  test("events carry run, command, file, args, result and timing", async () => {
    const { output, events } = await traced("$sum[1;$sum[2;3]]")
    expect(output).toBe("6")
    expect(events.map((e) => e.fn)).toEqual(["$sum", "$sum"])
    const [inner, outer] = events as [TraceEvent, TraceEvent]
    expect(outer).toMatchObject({ command: "test", file: "x.ds", parent: 0, depth: 0, args: ["1", "5"], result: "6" })
    expect(inner).toMatchObject({
      parent: outer.id,
      depth: 1,
      args: ["2", "3"],
      result: "5",
      span: { start: 7, end: 16 },
    })
    expect(inner.run).toBe(outer.run)
    expect(outer.ms).toBeGreaterThanOrEqual(inner.ms)
    expect(outer.run).toMatch(/^[0-9a-f]{8}$/)
  })

  test("runs get their own id", async () => {
    const a = await traced("$sum[1;1]")
    const b = await traced("$sum[1;1]")
    expect(a.events[0]?.run).not.toBe(b.events[0]?.run)
  })

  test("$if shows the branch taken and its condition as written", async () => {
    const { events } = await traced("$if[$sum[1;1] == 2;$toUpperCase[yes];$toUpperCase[no]]")
    expect(tree(events)).toEqual(["$if", "  $sum", "  $toUpperCase"])
    const top = events.find((e) => e.fn === "$if")
    expect(top?.args).toEqual(["$sum[1;1] == 2", "$toUpperCase[yes]", "$toUpperCase[no]"])
    expect(top?.result).toBe("YES")
  })

  test("$loop nests every iteration under the loop", async () => {
    const { output, events } = await traced("$loop[3;$sum[$get[i];1];i;true]")
    expect(output).toBe("234")
    expect(tree(events)).toEqual(["$loop", "  $sum", "    $get", "  $sum", "    $get", "  $sum", "    $get"])
  })

  test("$async children stay under $async even when they finish later", async () => {
    const events: TraceEvent[] = []
    const output = await run(compile("$async[$wait[5]$toUpperCase[late]]$toUpperCase[now]", registry), {
      trace: { emit: (e) => events.push(e) },
    })
    expect(output).toBe("NOW")
    while (events.length < 4) await Bun.sleep(5)
    expect(tree(events)).toEqual(["$async", "  $wait", "  $toUpperCase", "$toUpperCase"])
    const late = events.find((e) => e.fn === "$toUpperCase" && e.result === "LATE")
    expect(late?.depth).toBe(1)
    expect(new Set(events.map((e) => e.run)).size).toBe(1)
  })

  test("depth survives awaits inside a branch", async () => {
    const { events } = await traced("$if[true;$wait[1]$toUpperCase[a]]")
    expect(tree(events)).toEqual(["$if", "  $wait", "  $toUpperCase"])
    expect(events.find((e) => e.fn === "$toUpperCase")?.depth).toBe(1)
  })

  test("errors mark the failing call and every caller", async () => {
    const source = "$if[true;$toUpperCase[$jsonParse[{bad]]]"
    const events: TraceEvent[] = []
    expect(() => run(compile(source, registry), { trace: { emit: (e) => events.push(e) } })).toThrow()
    expect(events.map((e) => e.fn)).toEqual(["$jsonParse", "$toUpperCase", "$if"])
    for (const e of events) expect(e.error).toContain("$jsonParse")
    expect(events[0]?.span.start).toBe(source.indexOf("$jsonParse"))
    expect(events[0]?.result).toBeUndefined()
    expect(formatTrace(events, { source: () => source })).toContain(`✗ ${events[0]?.error} at 1:23`)
  })

  test("async errors are traced too", async () => {
    const events: TraceEvent[] = []
    await expect(
      Promise.resolve(run(compile("$wait[1]$jsonParse[{bad]", registry), { trace: { emit: (e) => events.push(e) } })),
    ).rejects.toThrow()
    expect(events.at(-1)?.fn).toBe("$jsonParse")
    expect(events.at(-1)?.error).toBeDefined()
  })

  test("$try catches without losing the error event", async () => {
    const { output, events } = await traced("$try[$jsonParse[{bad];caught]")
    expect(output).toBe("caught")
    expect(events.find((e) => e.fn === "$jsonParse")?.error).toBeDefined()
    expect(events.find((e) => e.fn === "$try")?.result).toBe("caught")
  })

  test("signals: $stop, $break, $return", async () => {
    const stop = await traced("a$stop b")
    expect(stop.output).toBeNull()
    expect(stop.events[0]).toMatchObject({ fn: "$stop", signal: "stop" })
    expect(stop.events[0]?.result).toBeUndefined()
    const loop = await traced("$loop[5;$if[$get[i] == 2;$break]$get[i];i;true]")
    expect(loop.output).toBe("1")
    expect(loop.events.find((e) => e.fn === "$break")?.signal).toBe("break")
    expect(loop.events.find((e) => e.fn === "$if" && e.signal)?.signal).toBe("break")
    const ret = await traced("$return[x]y")
    expect(ret.events[0]?.signal).toBe("return")
  })

  test("arguments that never finished show as written, still redacted", async () => {
    const events: TraceEvent[] = []
    const source = "$httpAddHeader[Authorization;Bot $jsonParse[{x]]"
    expect(() => run(compile(source, registry), { trace: { emit: (e) => events.push(e) } })).toThrow()
    const header = events.find((e) => e.fn === "$httpAddHeader")
    expect(header?.args).toEqual(["Authorization", "***"])
    expect(header?.error).toBeDefined()
    const { events: more } = await traced("$try[$toUpperCase[$jsonParse[{x]]]")
    expect(more.find((e) => e.fn === "$toUpperCase")?.args).toEqual(["$jsonParse[{x]"])
  })

  test("values are cut to 200 characters", async () => {
    const { events } = await traced("$repeat[ab;500]")
    const result = events[0]?.result as string
    expect(result.length).toBe(traceLimits.length)
    expect(result.endsWith("…")).toBe(true)
  })

  test("objects and arrays are shown as JSON", async () => {
    const { events } = await traced('$jsonParse[{"a":[1,2]}]')
    expect(events[0]?.result).toBe('{"a":[1,2]}')
  })

  test("rest arguments are listed one by one and missing optionals dropped", async () => {
    const { events } = await traced("$sum[1;2;3]$round[1.5]")
    expect(events[0]?.args).toEqual(["1", "2", "3"])
    expect(events[1]?.args).toEqual(["1.5"])
  })

  test("secrets, $env values and Authorization headers are redacted", async () => {
    const { events } = await traced(
      "$let[key;hunter2-secret]$env[key]$httpAddHeader[Authorization;Bot abc.def]$httpAddHeader[x-trace;fine]token-1234 $toUpperCase[my token-1234 x]",
      ["token-1234"],
    )
    const json = JSON.stringify(events)
    expect(json).not.toContain("abc.def")
    expect(json).not.toContain("token-1234")
    expect(events.find((e) => e.fn === "$env")).toMatchObject({ args: ["key"], result: "***" })
    expect(events.find((e) => e.args[0] === "Authorization")?.args).toEqual(["Authorization", "***"])
    expect(events.find((e) => e.args[0] === "x-trace")?.args).toEqual(["x-trace", "fine"])
    expect(events.find((e) => e.fn === "$toUpperCase")?.args).toEqual(["my *** x"])
  })

  test("stops at the event cap with one truncated event and keeps running", async () => {
    const { output, events } = await traced("$loop[6000;$let[x;1]]$sum[1;2]")
    expect(output).toBe("3")
    expect(events.length).toBe(traceLimits.events + 1)
    const last = events.find((e) => e.fn === "truncated")
    expect(last).toMatchObject({ args: [], ms: 0, id: traceLimits.events + 1 })
    expect(events.filter((e) => e.fn === "truncated").length).toBe(1)
    expect(events.some((e) => e.fn === "$loop")).toBe(true)
    expect(formatTrace(events)).toContain(`… trace stopped after ${traceLimits.events} calls`)
  })

  test("a throwing sink does not break the script", async () => {
    const output = run(compile("$sum[1;2]", registry), {
      trace: {
        emit: () => {
          throw new Error("sink")
        },
      },
    })
    expect(output).toBe("3")
  })

  test("no trace, no events, same output", () => {
    expect(run(compile("$sum[1;$sum[2;3]]", registry))).toBe("6")
  })

  test("formatTrace prints an indented tree", async () => {
    const { events } = await traced("$if[$sum[1;1] == 2;$toUpperCase[yes]]")
    const text = formatTrace(events, { source: () => "$if[$sum[1;1] == 2;$toUpperCase[yes]]" })
    const lines = text.split("\n")
    expect(lines[0]).toMatch(/^run [0-9a-f]{8} · test · x\.ds · [\d.]+ ms$/)
    expect(lines[1]).toMatch(/^ {2}\$if\[\$sum\[1;1\] == 2;\$toUpperCase\[yes\]\] → "YES" \([\d.]+ ms\)$/)
    expect(lines[2]).toMatch(/^ {4}\$sum\[1;1\] → "2"/)
    expect(lines[3]).toMatch(/^ {4}\$toUpperCase\[yes\] → "YES"/)
  })
})
