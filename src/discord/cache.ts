import type { APIChannel, APIGuild, APIRole, APIUser } from "discord-api-types/v10"
import type { EventName } from "@/discord/events"

type Id = { id: string }
type CachedGuild = APIGuild & { channels?: APIChannel[]; member_count?: number }

export class Cache {
  readonly guilds = new Map<string, CachedGuild>()
  readonly channels = new Map<string, APIChannel & { guild_id?: string }>()
  readonly users = new Map<string, APIUser>()
  private readonly loading = new Set<string>()
  private readonly unavailable = new Set<string>()
  /** Presences per guild by user ID; offline members are dropped, guild.presences reads from here. */
  private readonly presences = new Map<string, Map<string, unknown>>()
  /** Channels cached because they were fetched (DMs, channels of uncached guilds), oldest first. */
  private readonly fetched = new Set<string>()
  /** How many fetched channels are kept; channels of cached guilds are kept as long as their guild. */
  static fetchedChannels = 5000

  /** Caches a channel that was fetched rather than received with its guild, within fetchedChannels. */
  rememberChannel(channel: APIChannel & { guild_id?: string }): void {
    this.channels.set(channel.id, channel)
    if (channel.guild_id && this.guilds.has(channel.guild_id)) return
    this.fetched.delete(channel.id)
    this.fetched.add(channel.id)
    for (const id of this.fetched) {
      if (this.fetched.size <= Cache.fetchedChannels) break
      this.fetched.delete(id)
      const c = this.channels.get(id)
      if (!c?.guild_id || !this.guilds.has(c.guild_id)) this.channels.delete(id)
    }
  }

  /** guild.presences as an array view of the presence map, so updates are O(1) and readers are unchanged. */
  private presenceMap(guildId: string, initial?: Record<string, unknown>[]): Map<string, unknown> | undefined {
    const guild = this.guilds.get(guildId)
    if (!guild) return undefined
    let map = this.presences.get(guildId)
    if (!map || initial) {
      map = new Map()
      for (const p of initial ?? []) if (p.status !== "offline") map.set((p.user as Id).id, p)
      this.presences.set(guildId, map)
    }
    const view = map
    Object.defineProperty(guild, "presences", { get: () => [...view.values()], enumerable: true, configurable: true })
    return map
  }

  previous(event: string, data: unknown): unknown {
    const d = data as Record<string, unknown> & Id
    switch (event) {
      case "GUILD_UPDATE":
      case "GUILD_DELETE":
        return this.guilds.get(d.id)
      case "CHANNEL_UPDATE":
      case "CHANNEL_DELETE":
      case "THREAD_UPDATE":
      case "THREAD_DELETE":
        return this.channels.get(d.id)
      case "GUILD_ROLE_UPDATE":
      case "GUILD_ROLE_DELETE": {
        const id = (d.role as Id | undefined)?.id ?? (d.role_id as string)
        return this.guilds.get(d.guild_id as string)?.roles.find((r) => r.id === id)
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
      case "GUILD_CREATE":
        if (this.loading.delete(d.id)) return { derived, suppress: true }
        if (this.unavailable.delete(d.id)) return { derived: [["guildAvailable", data, undefined]], suppress: true }
        break
      case "GUILD_DELETE":
        if (d.unavailable) {
          this.unavailable.add(d.id)
          return { derived: [["guildUnavailable", data, this.guilds.get(d.id)]], suppress: true }
        }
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
    const guild = this.guilds.get(guildId) as unknown as Record<string, Id[] | undefined> | undefined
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
        const guild = { ...this.guilds.get(d.id), ...(d as unknown as CachedGuild) }
        this.guilds.set(d.id, guild)
        this.presenceMap(
          d.id,
          (d.presences as Record<string, unknown>[] | undefined) ??
            (guild as { presences?: Record<string, unknown>[] }).presences ??
            [],
        )
        for (const c of (d.channels as APIChannel[] | undefined) ?? [])
          this.channels.set(c.id, { ...c, guild_id: d.id })
        for (const t of (d.threads as APIChannel[] | undefined) ?? []) this.channels.set(t.id, { ...t, guild_id: d.id })
        return
      }
      case "GUILD_DELETE":
        if (d.unavailable) return
        this.guilds.delete(d.id)
        this.presences.delete(d.id)
        for (const [id, c] of this.channels) if (c.guild_id === d.id) this.channels.delete(id)
        return
      case "CHANNEL_CREATE":
      case "CHANNEL_UPDATE":
      case "CHANNEL_DELETE": {
        const guild = this.guilds.get(d.guild_id as string)
        if (guild?.channels) {
          const others = guild.channels.filter((c) => c.id !== d.id)
          guild.channels = event === "CHANNEL_DELETE" ? others : [...others, d as unknown as APIChannel]
        }
        if (event === "CHANNEL_DELETE") this.channels.delete(d.id)
        else this.channels.set(d.id, d as unknown as APIChannel)
        return
      }
      case "THREAD_CREATE":
      case "THREAD_UPDATE":
        this.channels.set(d.id, d as unknown as APIChannel)
        return
      case "THREAD_DELETE":
        this.channels.delete(d.id)
        return
      case "GUILD_ROLE_CREATE":
      case "GUILD_ROLE_UPDATE":
      case "GUILD_ROLE_DELETE": {
        const guild = this.guilds.get(d.guild_id as string)
        if (!guild) return
        const role = d.role as APIRole | undefined
        const id = role?.id ?? (d.role_id as string)
        const others = guild.roles.filter((r) => r.id !== id)
        guild.roles = role && event !== "GUILD_ROLE_DELETE" ? [...others, role] : others
        return
      }
      case "GUILD_MEMBER_ADD":
      case "GUILD_MEMBER_REMOVE": {
        const guild = this.guilds.get(d.guild_id as string)
        if (guild?.member_count !== undefined) guild.member_count += event === "GUILD_MEMBER_ADD" ? 1 : -1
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
        return
      }
      case "THREAD_LIST_SYNC":
        for (const t of (d.threads as APIChannel[] | undefined) ?? [])
          this.channels.set(t.id, { ...t, guild_id: d.guild_id as string })
        return
      case "VOICE_STATE_UPDATE": {
        const guild = this.guilds.get(d.guild_id as string) as unknown as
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
        const guild = this.guilds.get(d.guild_id as string) as unknown as Record<string, unknown> | undefined
        const key = event === "GUILD_EMOJIS_UPDATE" ? "emojis" : "stickers"
        if (guild) guild[key] = d[key]
        return
      }
    }
  }
}
