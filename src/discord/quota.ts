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
}

export const defaultTenantLimits: TenantLimits = {
  requests: 300,
  runs: 25,
  storeKeys: 10_000,
  storeBytes: 10 * 1024 * 1024,
}

export type QuotaKind = "requests" | "runs" | "storeKeys" | "storeBytes"

interface Usage {
  /** start of the current minute of requests, and the requests in it */
  minute: number
  requests: number
  runs: number
  /** stored keys and bytes, once counted: undefined until the first write needs them */
  store?: { keys: number; bytes: number }
}

const size = (key: string, value: Value) =>
  key.length + (JSON.stringify(value, (_, x) => (typeof x === "bigint" ? x.toString() : x))?.length ?? 0)

/** Every tenant's use of its limits, kept by the client. */
export class Quotas {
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
        for (const [k, v] of this.usage) if (v.runs === 0 && this.usage.delete(k) && this.usage.size < 9_000) break
      u = { minute: 0, requests: 0, runs: 0 }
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
    u.requests++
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
    }
  }

  /**
   * A tenant's view of the store that keeps it within its key and byte limits. The use is counted once,
   * from the store, on the first write, then kept up to date; expired keys are only noticed when a
   * write would go over, which counts again before refusing.
   */
  limitStore(store: Store, tenant: Tenant): Store {
    const u = this.of(tenant)
    const limits = this.limits
    const unlimited = limits.storeKeys === Number.POSITIVE_INFINITY && limits.storeBytes === Number.POSITIVE_INFINITY
    if (unlimited) return store
    const count = (): MaybePromise<{ keys: number; bytes: number }> =>
      then(store.list(""), (rows) => {
        u.store = { keys: rows.length, bytes: rows.reduce((n, [k, v]) => n + size(k, v), 0) }
        return u.store
      })
    const counted = (): MaybePromise<{ keys: number; bytes: number }> => u.store ?? count()
    const fits = (keys: number, bytes: number) => keys <= limits.storeKeys && bytes <= limits.storeBytes
    return {
      ...store,
      get: (key) => store.get(key),
      list: (prefix) => store.list(prefix),
      set: (key, value, ttl) =>
        then(counted(), () =>
          then(store.get(key), (old) => {
            const added = old === undefined ? 1 : 0
            const delta = size(key, value) - (old === undefined ? 0 : size(key, old))
            const check = (use: { keys: number; bytes: number }): MaybePromise<void> => {
              if (fits(use.keys + added, use.bytes + delta)) return
              return then(count(), (fresh) => {
                if (!fits(fresh.keys + added, fresh.bytes + delta))
                  this.refuse(tenant, `would store more than ${limits.storeKeys} keys or ${limits.storeBytes} bytes`)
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
      delete: (key) =>
        then(store.get(key), (old) =>
          then(store.delete(key), (deleted) => {
            if (deleted && old !== undefined && u.store) {
              u.store.keys = Math.max(0, u.store.keys - 1)
              u.store.bytes = Math.max(0, u.store.bytes - size(key, old))
            }
            return deleted
          }),
        ),
    }
  }
}
