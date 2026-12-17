import type { APIChannel, APIGuild, APIGuildMember, APIMessage, APIRole, APIUser } from "discord-api-types/v10"
import type { EventName } from "@/discord/events"
import { currentTenant, type Tenant } from "@/discord/sandbox"

type Id = { id: string }
type Member = APIGuildMember & { guild_id?: string }

const remember = <V>(map: Map<string, V>, key: string, value: V, cap: number): void => {
  map.delete(key)
  map.set(key, value)
  for (const k of map.keys()) {
    if (map.size <= cap) break
    map.delete(k)
  }
}
type CachedGuild = APIGuild & { channels?: APIChannel[]; member_count?: number }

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
  readonly raw = {
    guilds: new Map<string, CachedGuild>(),
    channels: new Map<string, APIChannel & { guild_id?: string }>(),
  }

  get guilds(): Map<string, CachedGuild> {
    const tenant = currentTenant()
    return tenant ? new TenantView(this.raw.guilds, tenant, (id, _, t) => id === t.guild) : this.raw.guilds
  }

  get channels(): Map<string, APIChannel & { guild_id?: string }> {
    const tenant = currentTenant()
    return tenant
      ? new TenantView(this.raw.channels, tenant, (id, c, t) => (t.guild ? c.guild_id === t.guild : id === t.dm))
      : this.raw.channels
  }

  readonly users = new Map<string, APIUser>()
  private readonly loading = new Set<string>()
  private readonly unavailable = new Set<string>()
  private readonly presences = new Map<string, Map<string, unknown>>()
  private readonly presenceLists = new WeakMap<Map<string, unknown>, unknown[]>()
  private readonly fetched = new Set<string>()
  private readonly members = new Map<string, Member>()
  private readonly messages = new Map<string, APIMessage>()
  static fetchedChannels = 5000
  static maxMembers = 10_000
  static maxMessages = 2_000

  member(guild: string, user: string): Member | undefined {
    return this.members.get(`${guild}:${user}`)
  }

  private rememberMember(guild: string, member: Member): void {
    const id = member.user?.id
    if (id) remember(this.members, `${guild}:${id}`, { ...member, guild_id: guild }, Cache.maxMembers)
  }

  private guildMembers(guild: CachedGuild): void {
    const prefix = `${guild.id}:`
    Object.defineProperty(guild, "members", {
      get: () => [...this.members].flatMap(([key, m]) => (key.startsWith(prefix) ? [m] : [])),
      enumerable: true,
      configurable: true,
    })
  }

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
      case "GUILD_MEMBER_UPDATE":
        return this.member(d.guild_id as string, (d.user as Id | undefined)?.id ?? "")
      case "MESSAGE_UPDATE":
      case "MESSAGE_DELETE":
        return this.messages.get(d.id)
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
        this.loading.delete(d.id)
        this.unavailable.delete(d.id)
        break
      case "GUILD_EMOJIS_UPDATE":
        this.diff(derived, d.guild_id as string, "emojis", d.emojis as Id[], "emoji")
        break
      case "GUILD_STICKERS_UPDATE":
        this.diff(derived, d.guild_id as string, "stickers", d.stickers as Id[], "sticker")
        break
      case "GUILD_MEMBER_UPDATE":
        if (!this.member(d.guild_id as string, (d.user as Id | undefined)?.id ?? ""))
          derived.push(["guildMemberAvailable", data, undefined])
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
        const { members, ...fields } = d as unknown as CachedGuild & { members?: Member[] }
        const guild = { ...this.raw.guilds.get(d.id), ...fields }
        this.raw.guilds.set(d.id, guild)
        for (const m of members ?? []) this.rememberMember(d.id, m)
        this.guildMembers(guild)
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
        for (const key of this.members.keys()) if (key.startsWith(`${d.id}:`)) this.members.delete(key)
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
      case "GUILD_MEMBER_UPDATE":
        this.rememberMember(d.guild_id as string, {
          ...this.member(d.guild_id as string, (d.user as Id | undefined)?.id ?? ""),
          ...(d as unknown as Member),
        })
        return
      case "GUILD_MEMBER_ADD":
      case "GUILD_MEMBER_REMOVE": {
        const guild = this.raw.guilds.get(d.guild_id as string)
        if (guild?.member_count !== undefined) guild.member_count += event === "GUILD_MEMBER_ADD" ? 1 : -1
        const presences = this.presences.get(d.guild_id as string)
        const user = (d.user as Id | undefined)?.id
        if (event === "GUILD_MEMBER_ADD") this.rememberMember(d.guild_id as string, d as unknown as Member)
        else this.members.delete(`${d.guild_id}:${user}`)
        if (event === "GUILD_MEMBER_REMOVE" && presences && user && presences.delete(user))
          this.presenceLists.delete(presences)
        return
      }
      case "USER_UPDATE":
        this.users.set(d.id, d as unknown as APIUser)
        return
      case "MESSAGE_CREATE":
      case "MESSAGE_UPDATE": {
        const message = { ...this.messages.get(d.id), ...(d as unknown as APIMessage) }
        remember(this.messages, d.id, message, Cache.maxMessages)
        const guild = d.guild_id as string | undefined
        if (guild && d.member && message.author)
          this.rememberMember(guild, {
            ...this.member(guild, message.author.id),
            ...(d.member as Member),
            user: message.author,
          })
        return
      }
      case "MESSAGE_DELETE":
        this.messages.delete(d.id)
        return
      case "MESSAGE_DELETE_BULK":
        for (const id of (d.ids as string[] | undefined) ?? []) this.messages.delete(id)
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
