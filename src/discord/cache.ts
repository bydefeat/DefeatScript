import type { APIChannel, APIGuild, APIRole, APIUser } from "discord-api-types/v10"
import type { EventName } from "@/discord/events"
import { currentTenant, type Tenant } from "@/discord/sandbox"

type Id = { id: string }
type CachedGuild = APIGuild & { channels?: APIChannel[]; member_count?: number }

/**
 * A map as one sandbox tenant sees it: only its own entries are read, listed, counted or deleted.
 * Writes go through, so channels a script fetched or created are cached for everyone.
 */
class TenantView<V> implements Map<string, V> {
  private readonly all: Map<string, V>
  private readonly tenant: Tenant
  private readonly visible: (key: string, value: V, tenant: Tenant) => boolean
  constructor(all: Map<string, V>, tenant: Tenant, visible: (key: string, value: V, tenant: Tenant) => boolean) {
    this.all = all
    this.tenant = tenant
    this.visible = visible
  }
  private sees(key: string, value: V | undefined): value is V {
    return value !== undefined && this.visible(key, value, this.tenant)
  }
  get(key: string): V | undefined {
    const value = this.all.get(key)
    return this.sees(key, value) ? value : undefined
  }
  has(key: string): boolean {
    return this.sees(key, this.all.get(key))
  }
  set(key: string, value: V): this {
    this.all.set(key, value)
    return this
  }
  delete(key: string): boolean {
    return this.has(key) && this.all.delete(key)
  }
  clear(): void {
    for (const key of [...this.keys()]) this.all.delete(key)
  }
  *entries(): MapIterator<[string, V]> {
    for (const [key, value] of this.all) if (this.visible(key, value, this.tenant)) yield [key, value]
  }
  *keys(): MapIterator<string> {
    for (const [key] of this.entries()) yield key
  }
  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value
  }
  [Symbol.iterator](): MapIterator<[string, V]> {
    return this.entries()
  }
  forEach(fn: (value: V, key: string, map: Map<string, V>) => void, self?: unknown): void {
    for (const [key, value] of this.entries()) fn.call(self, value, key, this)
  }
  get size(): number {
    let n = 0
    for (const _ of this.entries()) n++
    return n
  }
  get [Symbol.toStringTag](): string {
    return "Map"
  }
}

export class Cache {
  /** Every cached guild and channel, for the framework itself; scripts read them through guilds and channels. */
  readonly raw = {
    guilds: new Map<string, CachedGuild>(),
    channels: new Map<string, APIChannel & { guild_id?: string }>(),
  }

  /** Cached guilds; under sandbox, only the running script's own guild. */
  get guilds(): Map<string, CachedGuild> {
    const tenant = currentTenant()
    return tenant ? new TenantView(this.raw.guilds, tenant, (id, _, t) => id === t.guild) : this.raw.guilds
  }

  /** Cached channels; under sandbox, only the running script's own guild's (its DMs, in a DM). */
  get channels(): Map<string, APIChannel & { guild_id?: string }> {
    const tenant = currentTenant()
    return tenant ? new TenantView(this.raw.channels, tenant, (_, c, t) => c.guild_id === t.guild) : this.raw.channels
  }

  readonly users = new Map<string, APIUser>()
  private readonly loading = new Set<string>()
  private readonly unavailable = new Set<string>()
  /** Presences per guild by user ID; offline members are dropped, guild.presences reads from here. */
  private readonly presences = new Map<string, Map<string, unknown>>()
  /** guild.presences arrays, dropped when their map changes */
  private readonly presenceLists = new WeakMap<Map<string, unknown>, unknown[]>()
  /** Channels cached because they were fetched (DMs, channels of uncached guilds), oldest first. */
  private readonly fetched = new Set<string>()
  /** How many fetched channels are kept; channels of cached guilds are kept as long as their guild. */
  static fetchedChannels = 5000

  /** Caches a channel that was fetched rather than received with its guild, within fetchedChannels. */
  rememberChannel(channel: APIChannel & { guild_id?: string }): void {
    this.raw.channels.set(channel.id, channel)
    if (channel.guild_id && this.raw.guilds.has(channel.guild_id)) return
    this.fetched.delete(channel.id)
    this.fetched.add(channel.id)
    for (const id of this.fetched) {
      if (this.fetched.size <= Cache.fetchedChannels) break
      this.fetched.delete(id)
      const c = this.raw.channels.get(id)
      if (!c?.guild_id || !this.raw.guilds.has(c.guild_id)) this.raw.channels.delete(id)
    }
  }

  /** guild.presences as an array view of the presence map, so updates are O(1) and readers are unchanged. */
  private presenceMap(guildId: string, initial?: Record<string, unknown>[]): Map<string, unknown> | undefined {
    const guild = this.raw.guilds.get(guildId)
    if (!guild) return undefined
    let map = this.presences.get(guildId)
    if (!map || initial) {
      map = new Map()
      for (const p of initial ?? []) if (p.status !== "offline") map.set((p.user as Id).id, p)
      this.presences.set(guildId, map)
    }
    const view = map
    // the array is built once per change, not on every read of guild.presences
    Object.defineProperty(guild, "presences", {
      get: () => {
        let list = this.presenceLists.get(view)
        if (!list) {
          list = [...view.values()]
          this.presenceLists.set(view, list)
        }
        return list
      },
      enumerable: true,
      configurable: true,
    })
    return map
  }

  /** The cached presence of one member, without a scan of the guild's presences; undefined when offline or unknown. */
  presence(guildId: string, userId: string): unknown {
    return this.presences.get(guildId)?.get(userId)
  }

  previous(event: string, data: unknown): unknown {
    const d = data as Record<string, unknown> & Id
    switch (event) {
      case "GUILD_UPDATE":
      case "GUILD_DELETE":
        return this.raw.guilds.get(d.id)
      case "CHANNEL_UPDATE":
      case "CHANNEL_DELETE":
      case "THREAD_UPDATE":
      case "THREAD_DELETE":
        return this.raw.channels.get(d.id)
      case "GUILD_ROLE_UPDATE":
      case "GUILD_ROLE_DELETE": {
        const id = (d.role as Id | undefined)?.id ?? (d.role_id as string)
        return this.raw.guilds.get(d.guild_id as string)?.roles.find((r) => r.id === id)
      }
      case "USER_UPDATE":
        return this.users.get(d.id)
    }
    return undefined
  }

  derive(event: string, data: unknown): { derived: [EventName, unknown, unknown][]; suppress: boolean } {
    const d = data as Record<string, unknown> & Id
    const derived: [EventName, unknown, unknown][] = []
    switch (event) {
      case "READY":
        for (const g of (d.guilds as Id[] | undefined) ?? []) this.loading.add(g.id)
        break
      case "GUILD_CREATE": {
        // both sets are cleared, so neither can hold a guild that is long back
        const loading = this.loading.delete(d.id)
        const returning = this.unavailable.delete(d.id)
        if (returning) return { derived: [["guildAvailable", data, undefined]], suppress: true }
        if (loading) return { derived, suppress: true }
        break
      }
      case "GUILD_DELETE":
        if (d.unavailable) {
          this.unavailable.add(d.id)
          return { derived: [["guildUnavailable", data, this.raw.guilds.get(d.id)]], suppress: true }
        }
        // removed from the guild: a later join is a guildCreate, not a guild coming back
        this.loading.delete(d.id)
        this.unavailable.delete(d.id)
        break
      case "GUILD_EMOJIS_UPDATE":
        this.diff(derived, d.guild_id as string, "emojis", d.emojis as Id[], "emoji")
        break
      case "GUILD_STICKERS_UPDATE":
        this.diff(derived, d.guild_id as string, "stickers", d.stickers as Id[], "sticker")
        break
    }
    return { derived, suppress: false }
  }

  private diff(
    out: [EventName, unknown, unknown][],
    guildId: string,
    key: "emojis" | "stickers",
    next: Id[],
    prefix: "emoji" | "sticker",
  ): void {
    const guild = this.raw.guilds.get(guildId) as unknown as Record<string, Id[] | undefined> | undefined
    const before = new Map((guild?.[key] ?? []).map((x) => [x.id, x]))
    for (const item of next) {
      const old = before.get(item.id)
      const payload = { ...item, guild_id: guildId }
      if (!old) out.push([`${prefix}Create`, payload, undefined])
      else if (JSON.stringify(old) !== JSON.stringify(item))
        out.push([`${prefix}Update`, payload, { ...old, guild_id: guildId }])
      before.delete(item.id)
    }
    for (const old of before.values()) out.push([`${prefix}Delete`, { ...old, guild_id: guildId }, undefined])
  }

  update(event: string, data: unknown): void {
    const d = data as Record<string, unknown> & Id
    switch (event) {
      case "GUILD_CREATE":
      case "GUILD_UPDATE": {
        const guild = { ...this.raw.guilds.get(d.id), ...(d as unknown as CachedGuild) }
        this.raw.guilds.set(d.id, guild)
        this.presenceMap(
          d.id,
          (d.presences as Record<string, unknown>[] | undefined) ??
            (guild as { presences?: Record<string, unknown>[] }).presences ??
            [],
        )
        for (const c of (d.channels as APIChannel[] | undefined) ?? [])
          this.raw.channels.set(c.id, { ...c, guild_id: d.id })
        for (const t of (d.threads as APIChannel[] | undefined) ?? [])
          this.raw.channels.set(t.id, { ...t, guild_id: d.id })
        return
      }
      case "GUILD_DELETE":
        if (d.unavailable) return
        this.raw.guilds.delete(d.id)
        this.presences.delete(d.id)
        for (const [id, c] of this.raw.channels) if (c.guild_id === d.id) this.raw.channels.delete(id)
        return
      case "CHANNEL_CREATE":
      case "CHANNEL_UPDATE":
      case "CHANNEL_DELETE": {
        const guild = this.raw.guilds.get(d.guild_id as string)
        if (guild?.channels) {
          const others = guild.channels.filter((c) => c.id !== d.id)
          guild.channels = event === "CHANNEL_DELETE" ? others : [...others, d as unknown as APIChannel]
        }
        if (event === "CHANNEL_DELETE") this.raw.channels.delete(d.id)
        else this.raw.channels.set(d.id, d as unknown as APIChannel)
        return
      }
      case "THREAD_CREATE":
      case "THREAD_UPDATE":
        this.raw.channels.set(d.id, d as unknown as APIChannel)
        return
      case "THREAD_DELETE":
        this.raw.channels.delete(d.id)
        return
      case "GUILD_ROLE_CREATE":
      case "GUILD_ROLE_UPDATE":
      case "GUILD_ROLE_DELETE": {
        const guild = this.raw.guilds.get(d.guild_id as string)
        if (!guild) return
        const role = d.role as APIRole | undefined
        const id = role?.id ?? (d.role_id as string)
        const others = guild.roles.filter((r) => r.id !== id)
        guild.roles = role && event !== "GUILD_ROLE_DELETE" ? [...others, role] : others
        return
      }
      case "GUILD_MEMBER_ADD":
      case "GUILD_MEMBER_REMOVE": {
        const guild = this.raw.guilds.get(d.guild_id as string)
        if (guild?.member_count !== undefined) guild.member_count += event === "GUILD_MEMBER_ADD" ? 1 : -1
        const presences = this.presences.get(d.guild_id as string)
        const user = (d.user as Id | undefined)?.id
        if (event === "GUILD_MEMBER_REMOVE" && presences && user && presences.delete(user))
          this.presenceLists.delete(presences)
        return
      }
      case "USER_UPDATE":
        this.users.set(d.id, d as unknown as APIUser)
        return
      case "PRESENCE_UPDATE": {
        const map = this.presenceMap(d.guild_id as string)
        const id = (d.user as Id | undefined)?.id
        if (!map || !id) return
        if (d.status === "offline") map.delete(id)
        else map.set(id, d)
        this.presenceLists.delete(map)
        return
      }
      case "THREAD_LIST_SYNC":
        for (const t of (d.threads as APIChannel[] | undefined) ?? [])
          this.raw.channels.set(t.id, { ...t, guild_id: d.guild_id as string })
        return
      case "VOICE_STATE_UPDATE": {
        const guild = this.raw.guilds.get(d.guild_id as string) as unknown as
          | Record<string, Record<string, unknown>[] | undefined>
          | undefined
        if (!guild) return
        const id = d.user_id as string
        const rest = (guild.voice_states ?? []).filter((x) => x.user_id !== id)
        guild.voice_states = d.channel_id ? [...rest, d] : rest
        return
      }
      case "GUILD_EMOJIS_UPDATE":
      case "GUILD_STICKERS_UPDATE": {
        const guild = this.raw.guilds.get(d.guild_id as string) as unknown as Record<string, unknown> | undefined
        const key = event === "GUILD_EMOJIS_UPDATE" ? "emojis" : "stickers"
        if (guild) guild[key] = d[key]
        return
      }
    }
  }
}
