import { toJSON, type Value } from "@/core"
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

export interface SqliteStoreOptions {
  /** Milliseconds between sweeps that delete expired keys; 0 turns sweeping off. Default 10 minutes. */
  sweepInterval?: number
  /** Milliseconds a write waits for another process holding the database lock. Default 5000. */
  busyTimeout?: number
}

export async function sqliteStore(
  path: string,
  table = "defeat_kv",
  options: SqliteStoreOptions = {},
): Promise<Store & { close(): void; sweep(): number }> {
  if (!/^\w+$/.test(table)) throw new Error(`Invalid table name "${table}"`)
  const { open } = (await import("#sqlite")) as { open: (path: string) => SqliteDatabase }
  const db = open(path)
  const busy = Math.max(0, Math.floor(options.busyTimeout ?? 5000))
  db.exec(`PRAGMA busy_timeout = ${busy}`)
  // WAL lets readers go on while one connection writes; in-memory databases keep their own journal mode
  if (path !== ":memory:" && path !== "") {
    db.exec("PRAGMA journal_mode = WAL")
    db.exec("PRAGMA synchronous = NORMAL")
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)`)
  const getStmt = db.prepare(`SELECT value FROM ${table} WHERE key = ? AND (expires = 0 OR expires > ?)`)
  const setStmt = db.prepare(
    `INSERT INTO ${table} (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires`,
  )
  const delStmt = db.prepare(`DELETE FROM ${table} WHERE key = ?`)
  const listStmt = db.prepare(
    `SELECT key, value FROM ${table} WHERE substr(key, 1, length(?)) = ? AND (expires = 0 OR expires > ?) ORDER BY key`,
  )
  db.exec(`CREATE INDEX IF NOT EXISTS ${table}_expires ON ${table} (expires) WHERE expires != 0`)
  const sweepStmt = db.prepare(`DELETE FROM ${table} WHERE expires != 0 AND expires <= ?`)
  const sweep = () => Number(sweepStmt.run(Date.now()).changes)
  sweep()
  const every = options.sweepInterval ?? 600_000
  // expired keys that are never read again would otherwise stay on disk forever
  // a busy or closed database must not throw out of a timer, which would end the process
  const timer =
    every > 0
      ? setInterval(() => {
          try {
            sweep()
          } catch {
            // the next sweep tries again
          }
        }, every)
      : undefined
  timer?.unref?.()
  let closed = false
  return {
    sweep,
    get: (key) => {
      const row = getStmt.get(key, Date.now()) as { value: string } | undefined
      return row ? (JSON.parse(row.value) as Value) : undefined
    },
    set: (key, value, ttl) => {
      setStmt.run(
        key,
        // JSON has no NaN or Infinity: kept as their text, which a script reads the same, not as null.
        // The text is capped as it is written: a value that holds one array many times over can be
        // small in memory and gigabytes as text
        toJSON(value, { nonFinite: "text" }) ?? "null",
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
      if (closed) return
      closed = true
      clearInterval(timer)
      for (const s of [getStmt, setStmt, delStmt, listStmt, sweepStmt]) s.finalize?.()
      db.close()
    },
  }
}
