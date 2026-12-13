import type { APIChannel, APIGuild, APIRole, APIUser } from "discord-api-types/v10"

type Id = { id: string }
type CachedGuild = APIGuild & { channels?: APIChannel[]; member_count?: number }

export class Cache {
  readonly guilds = new Map<string, CachedGuild>()
  readonly channels = new Map<string, APIChannel & { guild_id?: string }>()
  readonly users = new Map<string, APIUser>()

  update(event: string, data: unknown): void {
    const d = data as Record<string, unknown> & Id
    switch (event) {
      case "GUILD_CREATE":
      case "GUILD_UPDATE": {
        const guild = { ...this.guilds.get(d.id), ...(d as unknown as CachedGuild) }
        this.guilds.set(d.id, guild)
        for (const c of (d.channels as APIChannel[] | undefined) ?? [])
          this.channels.set(c.id, { ...c, guild_id: d.id })
        for (const t of (d.threads as APIChannel[] | undefined) ?? []) this.channels.set(t.id, { ...t, guild_id: d.id })
        return
      }
      case "GUILD_DELETE":
        if (d.unavailable) return
        this.guilds.delete(d.id)
        for (const [id, c] of this.channels) if (c.guild_id === d.id) this.channels.delete(id)
        return
      case "CHANNEL_CREATE":
      case "CHANNEL_UPDATE":
      case "THREAD_CREATE":
      case "THREAD_UPDATE":
        this.channels.set(d.id, d as unknown as APIChannel)
        return
      case "CHANNEL_DELETE":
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
    }
  }
}
