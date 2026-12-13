import type { Value } from "@/core"
import type { SqliteDatabase, Store } from "@/store/types"

export type { Store } from "@/store/types"

export function memoryStore(): Store {
  const data = new Map<string, { value: Value; expires: number }>()
  let writes = 0
  const live = (key: string) => {
    const entry = data.get(key)
    if (entry?.expires && entry.expires <= Date.now()) {
      data.delete(key)
      return undefined
    }
    return entry
  }
  return {
    get: (key) => live(key)?.value,
    set: (key, value, ttl) => {
      if (++writes % 1000 === 0) for (const k of data.keys()) live(k)
      data.set(key, { value, expires: ttl ? Date.now() + ttl : 0 })
    },
    delete: (key) => data.delete(key),
    list: (prefix) => {
      const out: [string, Value][] = []
      for (const key of data.keys()) {
        const entry = key.startsWith(prefix) ? live(key) : undefined
        if (entry) out.push([key, entry.value])
      }
      return out
    },
  }
}

export async function sqliteStore(path: string, table = "defeat_kv"): Promise<Store & { close(): void }> {
  if (!/^\w+$/.test(table)) throw new Error(`Invalid table name "${table}"`)
  const { open } = (await import("#sqlite")) as { open: (path: string) => SqliteDatabase }
  const db = open(path)
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)`)
  const getStmt = db.prepare(`SELECT value FROM ${table} WHERE key = ? AND (expires = 0 OR expires > ?)`)
  const setStmt = db.prepare(
    `INSERT INTO ${table} (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires`,
  )
  const delStmt = db.prepare(`DELETE FROM ${table} WHERE key = ?`)
  const listStmt = db.prepare(
    `SELECT key, value FROM ${table} WHERE substr(key, 1, length(?)) = ? AND (expires = 0 OR expires > ?) ORDER BY key`,
  )
  db.exec(`DELETE FROM ${table} WHERE expires != 0 AND expires <= ${Date.now()}`)
  return {
    get: (key) => {
      const row = getStmt.get(key, Date.now()) as { value: string } | undefined
      return row ? (JSON.parse(row.value) as Value) : undefined
    },
    set: (key, value, ttl) => {
      setStmt.run(
        key,
        JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
        ttl ? Date.now() + ttl : 0,
      )
    },
    delete: (key) => Number(delStmt.run(key).changes) > 0,
    list: (prefix) =>
      (listStmt.all(prefix, prefix, Date.now()) as { key: string; value: string }[]).map((r) => [
        r.key,
        JSON.parse(r.value) as Value,
      ]),
    close: () => {
      for (const s of [getStmt, setStmt, delStmt, listStmt]) s.finalize?.()
      db.close()
    },
  }
}
