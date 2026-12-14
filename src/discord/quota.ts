import { DefeatError, type MaybePromise, then, type Value } from "@/core"
import { type Tenant, tenantKey } from "@/discord/sandbox"
import type { Store } from "@/store"

/**
 * What one sandboxed guild (or DM) may use, so one busy or hostile server cannot take the bot's shared
 * capacity from the others. Infinity turns a limit off.
 */
export interface TenantLimits {
  /** Discord requests its scripts may send per minute (the bot as a whole gets about 3000) */
  requests: number
  /** Script runs of it going on at once */
  runs: number
  /** Keys it may keep in the store */
  storeKeys: number
  /** Bytes its stored keys and values may take, counted as JSON text */
  storeBytes: number
  /** Schedules ($schedule) it may have waiting */
  schedules: number
  /**
   * Of its Discord requests, how many may be refused (401, 403, 429) in 10 minutes before the rest of
   * the 10 minutes are refused here: Discord bans the bot's IP for an hour at 10 000 such answers for
   * the whole bot, and one guild must not bring the others down that way.
   */
  invalidRequests: number
}

export const defaultTenantLimits: TenantLimits = {
  requests: 300,
  runs: 25,
  storeKeys: 10_000,
  storeBytes: 10 * 1024 * 1024,
  schedules: 100,
  invalidRequests: 1_000,
}

export type QuotaKind = "requests" | "runs" | "storeKeys" | "storeBytes" | "schedules" | "invalidRequests"

const INVALID_WINDOW = 10 * 60_000

interface Usage {
  /** start of the current minute of requests, and the requests in it */
  minute: number
  requests: number
  runs: number
  /** start of the current 10 minutes of refused requests, and how many were refused */
  invalidStart: number
  invalid: number
  /** stored keys and bytes, once counted: undefined until the first write needs them */
  store?: { keys: number; bytes: number }
  /** when a write over the quota last counted the store again */
  recounted?: number
  /** the store write or delete going on, which the next one waits for */
  lock?: Promise<void>
}

const size = (key: string, value: Value) =>
  key.length + (JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x))?.length ?? 0)

/** Every tenant's use of its limits, kept by the client. */
export class Quotas {
  /**
   * A write over the store quota counts the tenant's store again first, since expired keys free room;
   * at most this often (ms), because a count reads every key of the tenant
   */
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
      // forget the quietest tenants first: one entry per DM channel ever seen must not pile up
      if (this.usage.size >= 10_000)
        for (const [k, v] of this.usage)
          if (v.runs === 0 && !v.lock && v.invalid === 0 && this.usage.delete(k) && this.usage.size < 9_000) break
      u = { minute: 0, requests: 0, runs: 0, invalidStart: 0, invalid: 0 }
      this.usage.set(key, u)
    }
    return u
  }

  private refuse(tenant: Tenant, what: string): never {
    const who = tenant.guild ? `This server` : "This DM"
    throw new DefeatError(`${who}'s scripts ${what}: the sandbox quota is reached`)
  }

  /** Counts one Discord request, or refuses it once the minute's quota is used up. */
  request(tenant: Tenant): void {
    const u = this.of(tenant)
    const now = Date.now()
    if (now - u.minute >= 60_000) {
      u.minute = now
      u.requests = 0
    }
    if (u.requests >= this.limits.requests)
      this.refuse(tenant, `sent ${this.limits.requests} Discord requests within a minute`)
    if (this.invalidOf(u, now) >= this.limits.invalidRequests)
      this.refuse(tenant, `got ${this.limits.invalidRequests} refused Discord requests within 10 minutes`)
    u.requests++
  }

  private invalidOf(u: Usage, now: number): number {
    if (now - u.invalidStart >= INVALID_WINDOW) {
      u.invalidStart = now
      u.invalid = 0
    }
    return u.invalid
  }

  /** Counts a request of the tenant's that Discord refused with 401, 403 or 429. */
  invalid(tenant: Tenant): void {
    const u = this.of(tenant)
    this.invalidOf(u, Date.now())
    u.invalid++
  }

  /** Counts a run that starts; the returned function ends it. Refused while too many are going on. */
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

  /** How much of a limit a tenant uses now (stored keys and bytes once something was written). */
  used(tenant: Tenant, kind: QuotaKind): number {
    const u = this.of(tenant)
    switch (kind) {
      case "requests":
        return Date.now() - u.minute < 60_000 ? u.requests : 0
      case "runs":
        return u.runs
      case "storeKeys":
        return u.store?.keys ?? 0
      case "storeBytes":
        return u.store?.bytes ?? 0
      case "invalidRequests":
        return Date.now() - u.invalidStart < INVALID_WINDOW ? u.invalid : 0
      case "schedules":
        // counted where the schedules are kept: see schedulesOf
        return 0
    }
  }

  /**
   * A tenant's view of the store that keeps it within its key and byte limits. The use is counted once,
   * from the store, on the first write, then kept up to date; expired keys are only noticed when a
   * write would go over, which counts again (at most every few seconds) before refusing. Writes and
   * deletes of one tenant go one at a time, so writes at once cannot all pass the same check.
   */
  limitStore(store: Store, tenant: Tenant): Store {
    const limits = this.limits
    const unlimited = limits.storeKeys === Number.POSITIVE_INFINITY && limits.storeBytes === Number.POSITIVE_INFINITY
    if (unlimited) return store
    // looked up on every use: the tenant's entry may have been forgotten and made again since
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
                // writes refused one after another count once: a count reads every key of the tenant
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
