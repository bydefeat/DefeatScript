import type { MaybePromise, Value } from "@/core"

export interface Store {
  get(key: string): MaybePromise<Value | undefined>
  set(key: string, value: Value, ttl?: number): MaybePromise<void>
  delete(key: string): MaybePromise<boolean>
  list(prefix: string): MaybePromise<[string, Value][]>
}

export interface SqliteStatement {
  get(...params: unknown[]): unknown
  run(...params: unknown[]): { changes: number | bigint }
  all(...params: unknown[]): unknown[]
  finalize?(): void
}

export interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}
