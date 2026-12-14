import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { memoryStore, type Store, sqliteStore } from "@/store"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const contract = (name: string, make: () => Promise<Store> | Store) =>
  describe(name, () => {
    test("get, set, delete keep value types", async () => {
      const s = await make()
      await s.set("a", { n: 1, list: [true, null] })
      await s.set("b", 2)
      expect(await s.get("a")).toEqual({ n: 1, list: [true, null] })
      expect(await s.get("b")).toBe(2)
      expect(await s.get("missing")).toBeUndefined()
      expect(await s.delete("b")).toBe(true)
      expect(await s.delete("b")).toBe(false)
    })

    test("list by prefix", async () => {
      const s = await make()
      await s.set("var:user:1:a", 1)
      await s.set("var:user:1:b", 2)
      await s.set("var:user:2:a", 3)
      expect(await s.list("var:user:1:")).toEqual([
        ["var:user:1:a", 1],
        ["var:user:1:b", 2],
      ])
    })

    test("ttl expires entries", async () => {
      const s = await make()
      await s.set("t", "x", 20)
      expect(await s.get("t")).toBe("x")
      await sleep(30)
      expect(await s.get("t")).toBeUndefined()
      expect(await s.list("t")).toEqual([])
    })
  })

contract("memoryStore", () => memoryStore())
contract("sqliteStore", () => sqliteStore(":memory:"))

describe("sqliteStore on disk", () => {
  test("data survives reopening", async () => {
    const dir = mkdtempSync(join(tmpdir(), "defeat-"))
    const file = join(dir, "bot.db")
    const a = await sqliteStore(file)
    a.set("coins", 42)
    a.close()
    const b = await sqliteStore(file)
    expect(b.get("coins")).toBe(42)
    b.close()
    rmSync(dir, { recursive: true, force: true })
  })

  test("uses WAL and sweeps expired keys that are never read again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "defeat-"))
    const file = join(dir, "bot.db")
    const store = await sqliteStore(file, "kv", { sweepInterval: 0 })
    store.set("short", 1, 5)
    store.set("keep", 2)
    await new Promise((r) => setTimeout(r, 20))
    expect(store.sweep()).toBe(1)
    expect(store.sweep()).toBe(0)
    expect(store.get("keep")).toBe(2)
    store.close()
    store.close()
    const { Database } = await import("bun:sqlite")
    const raw = new Database(file)
    expect((raw.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal")
    expect(raw.query("SELECT count(*) AS n FROM kv").get()).toEqual({ n: 1 })
    raw.close()
    rmSync(dir, { recursive: true, force: true })
  })

  test("rejects unsafe table names", async () => {
    await expect(sqliteStore(":memory:", "x; DROP TABLE y")).rejects.toThrow("Invalid table name")
  })
})
