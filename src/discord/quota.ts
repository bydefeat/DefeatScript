import { DefeatError, type MaybePromise, then, type Value } from "@/core"
import { type Tenant, tenantKey } from "@/discord/sandbox"
import type { Store } from "@/store"

export interface TenantLimits {
  requests: number
  gatewayCommands: number
  runs: number
  storeKeys: number
  storeBytes: number
  schedules: number
  invalidRequests: number
  timerTicks: number
}

export const defaultTenantLimits: TenantLimits = {
  requests: 300,
  gatewayCommands: 20,
  runs: 25,
  storeKeys: 10_000,
  storeBytes: 10 * 1024 * 1024,
  schedules: 100,
  invalidRequests: 1_000,
  timerTicks: 120,
}

export type QuotaKind =
  "requests" | "gatewayCommands" | "runs" | "storeKeys" | "storeBytes" | "schedules" | "invalidRequests" | "timerTicks"

const INVALID_WINDOW = 10 * 60_000

interface Minute {
  start: number
  count: number
}

interface Usage {
  requests: Minute
  gatewayCommands: Minute
  timerTicks: Minute
  runs: number
  invalidStart: number
  invalid: number
  store?: { keys: number; bytes: number }
  recounted?: number
  lock?: Promise<void>
}

const size = (key: string, value: Value) =>
  key.length + (JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x))?.length ?? 0)

export class Quotas {
  static recountEvery = 1_000
  readonly limits: TenantLimits
  private readonly usage = new Map<string, Usage>()

  constructor(limits: Partial<TenantLimits> = {}) {
    this.limits = { ...defaultTenantLimits, ...limits }
  }

  private of(tenant: Tenant): Usage {
    const key = tenantKey(tenant)
    let u = this.usage.get(key)
    if (!u) {
      if (this.usage.size >= 10_000)
        for (const [k, v] of this.usage)
          if (v.runs === 0 && !v.lock && v.invalid === 0 && this.usage.delete(k) && this.usage.size < 9_000) break
      u = {
        requests: { start: 0, count: 0 },
        gatewayCommands: { start: 0, count: 0 },
        timerTicks: { start: 0, count: 0 },
        runs: 0,
        invalidStart: 0,
        invalid: 0,
      }
      this.usage.set(key, u)
    }
    return u
  }

  private refuse(tenant: Tenant, what: string): never {
    const who = tenant.guild ? `This server` : "This DM"
    throw new DefeatError(`${who}'s scripts ${what}: the sandbox quota is reached`)
  }

  private minute(u: Usage, kind: "requests" | "gatewayCommands" | "timerTicks", now: number): Minute {
    const m = u[kind]
    if (now - m.start >= 60_000) {
      m.start = now
      m.count = 0
    }
    return m
  }

  request(tenant: Tenant): void {
    const u = this.of(tenant)
    const now = Date.now()
    const m = this.minute(u, "requests", now)
    if (m.count >= this.limits.requests)
      this.refuse(tenant, `sent ${this.limits.requests} Discord requests within a minute`)
    if (this.invalidOf(u, now) >= this.limits.invalidRequests)
      this.refuse(tenant, `got ${this.limits.invalidRequests} refused Discord requests within 10 minutes`)
    m.count++
  }

  gatewayCommand(tenant: Tenant): void {
    const m = this.minute(this.of(tenant), "gatewayCommands", Date.now())
    if (m.count >= this.limits.gatewayCommands)
      this.refuse(
        tenant,
        `sent ${this.limits.gatewayCommands} gateway commands (voice, member requests) within a minute`,
      )
    m.count++
  }

  timerTick(tenant: Tenant): void {
    const m = this.minute(this.of(tenant), "timerTicks", Date.now())
    if (m.count >= this.limits.timerTicks)
      this.refuse(tenant, `ran ${this.limits.timerTicks} timer ticks ($setTimeout, $setInterval) within a minute`)
    m.count++
  }

  private invalidOf(u: Usage, now: number): number {
    if (now - u.invalidStart >= INVALID_WINDOW) {
      u.invalidStart = now
      u.invalid = 0
    }
    return u.invalid
  }

  invalid(tenant: Tenant): void {
    const u = this.of(tenant)
    this.invalidOf(u, Date.now())
    u.invalid++
  }

  enter(tenant: Tenant): () => void {
    const u = this.of(tenant)
    if (u.runs >= this.limits.runs) this.refuse(tenant, `are running ${this.limits.runs} times at once`)
    u.runs++
    let left = false
    return () => {
      if (left) return
      left = true
      u.runs--
    }
  }

  used(tenant: Tenant, kind: QuotaKind): number {
    const u = this.of(tenant)
    switch (kind) {
      case "requests":
      case "gatewayCommands":
      case "timerTicks":
        return Date.now() - u[kind].start < 60_000 ? u[kind].count : 0
      case "runs":
        return u.runs
      case "storeKeys":
        return u.store?.keys ?? 0
      case "storeBytes":
        return u.store?.bytes ?? 0
      case "invalidRequests":
        return Date.now() - u.invalidStart < INVALID_WINDOW ? u.invalid : 0
      case "schedules":
        return 0
    }
  }

  limitStore(store: Store, tenant: Tenant): Store {
    const limits = this.limits
    const unlimited = limits.storeKeys === Number.POSITIVE_INFINITY && limits.storeBytes === Number.POSITIVE_INFINITY
    if (unlimited) return store
    const usage = () => this.of(tenant)
    const count = (u: Usage): MaybePromise<{ keys: number; bytes: number }> =>
      then(store.list(""), (rows) => {
        u.store = { keys: rows.length, bytes: rows.reduce((n, [k, v]) => n + size(k, v), 0) }
        return u.store
      })
    const fits = (keys: number, bytes: number) => keys <= limits.storeKeys && bytes <= limits.storeBytes
    const exclusive = <T>(op: (u: Usage) => MaybePromise<T>): MaybePromise<T> => {
      const u = usage()
      const before = u.lock
      const result = before ? before.then(() => op(u)) : op(u)
      if (result instanceof Promise) {
        const done = result.then(
          () => {},
          () => {},
        )
        u.lock = done
        void done.then(() => {
          if (u.lock === done) u.lock = undefined
        })
      }
      return result
    }
    return {
      ...store,
      get: (key) => store.get(key),
      list: (prefix) => store.list(prefix),
      set: (key, value, ttl) =>
        exclusive((u) =>
          then(u.store ?? count(u), () =>
            then(store.get(key), (old) => {
              const added = old === undefined ? 1 : 0
              const delta = size(key, value) - (old === undefined ? 0 : size(key, old))
              const check = (use: { keys: number; bytes: number }): MaybePromise<void> => {
                if (fits(use.keys + added, use.bytes + delta)) return
                const refuse = () =>
                  this.refuse(tenant, `would store more than ${limits.storeKeys} keys or ${limits.storeBytes} bytes`)
                if (Date.now() - (u.recounted ?? 0) < Quotas.recountEvery) refuse()
                u.recounted = Date.now()
                return then(count(u), (fresh) => {
                  if (!fits(fresh.keys + added, fresh.bytes + delta)) refuse()
                })
              }
              return then(check(u.store as { keys: number; bytes: number }), () =>
                then(store.set(key, value, ttl), () => {
                  const use = u.store as { keys: number; bytes: number }
                  use.keys += added
                  use.bytes += delta
                }),
              )
            }),
          ),
        ),
      delete: (key) =>
        exclusive((u) =>
          then(store.get(key), (old) =>
            then(store.delete(key), (deleted) => {
              if (deleted && old !== undefined && u.store) {
                u.store.keys = Math.max(0, u.store.keys - 1)
                u.store.bytes = Math.max(0, u.store.bytes - size(key, old))
              }
              return deleted
            }),
          ),
        ),
    }
  }
}
