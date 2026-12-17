import { afterEach, expect, test } from "bun:test"
import { Rest } from "@/discord/rest"

const original = AbortSignal.timeout

afterEach(() => {
  AbortSignal.timeout = original
})

test("file uploads pass a whole number of milliseconds to AbortSignal.timeout, as Node requires", async () => {
  const delays: number[] = []
  AbortSignal.timeout = (ms: number) => {
    delays.push(ms)
    if (!Number.isInteger(ms)) throw new RangeError(`The value of "delay" is out of range. Received ${ms}`)
    return original(ms)
  }
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ id: "1" }) })
  try {
    const rest = new Rest("token", `http://localhost:${server.port}/api`)
    const sent = await rest.request<{ id: string }>("POST", "/channels/1/messages", { content: "x" }, undefined, [
      { name: "x.txt", data: "hello world" },
    ])
    expect(sent.id).toBe("1")
    expect(delays.length).toBeGreaterThan(0)
    expect(delays.every(Number.isInteger)).toBe(true)
  } finally {
    server.stop(true)
  }
})
