import { type APIChannel, type APIMessage, type APIUser, UserFlags } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { contextChannel, contextUser, discord } from "@/discord/data"
import { cdn, defaultAvatar, flagNames, hex, ID, join, type Out, ok, userAvatar } from "@/discord/modules/member/shared"
import { DiscordAPIError } from "@/discord/rest"
import { snowflakeTime } from "@/discord/views"

type User = APIUser & {
  primary_guild?: { identity_guild_id?: string; identity_enabled?: boolean; tag?: string; badge?: string }
}

export const knownUsers = (client: DefeatClient) => {
  const users = new Map<string, APIUser>()
  for (const g of client.cache.guilds.values())
    for (const m of (g as { members?: { user?: APIUser }[] }).members ?? []) if (m.user) users.set(m.user.id, m.user)
  for (const [id, u] of client.cache.users) users.set(id, u)
  return users
}

const loadUser = async (ctx: Ctx, fn: string, id?: string): Promise<User> => {
  const { client, message } = discord(ctx)
  const uid = contextUser(ctx, fn, id)
  return (uid === message?.author.id ? message.author : await client.fetchUser(uid)) as User
}

const dmChannel = (ctx: Ctx, user: string) =>
  discord(ctx).client.rest.request<APIChannel>("POST", "/users/@me/channels", { recipient_id: user })

const getter = (name: string, get: (u: User) => Out) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string()],
    run: async (ctx, id) => get(await loadUser(ctx, name, id)),
  })

const image = (name: string, get: (u: User, size?: number, ext?: string) => Out, defaultSize?: number) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.number().optional(), arg.string().optional()],
    run: async (ctx, id, size, ext) => get(await loadUser(ctx, name, id), size || defaultSize, ext),
  })

const flags = (u: User) => u.public_flags ?? u.flags

export default defineModule({
  name: "user",
  functions: [
    defineFunction({ name: "$authorID", run: (ctx) => contextUser(ctx, "$authorID") }),
    defineFunction({
      name: "$username",
      brackets: false,
      args: [arg.string().optional()],
      run: async (ctx, id) => (await loadUser(ctx, "$username", id)).username,
    }),
    defineFunction({
      name: "$deleteDM",
      args: [arg.string()],
      run: async (ctx, id) => {
        const channel = await dmChannel(ctx, contextUser(ctx, "$deleteDM", id)).catch(() => undefined)
        return !!channel && ok(discord(ctx).client.rest.request("DELETE", `/channels/${channel.id}`))
      },
    }),
    defineFunction({
      name: "$isUserDMEnabled",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, id) => {
        try {
          const channel = await dmChannel(ctx, contextUser(ctx, "$isUserDMEnabled", id))
          await discord(ctx).client.rest.request("POST", `/channels/${channel.id}/messages`, { content: "" })
          return true
        } catch (e) {
          return e instanceof DiscordAPIError && e.code === 50006
        }
      },
    }),
    defineFunction({
      name: "$sendDM",
      args: [arg.string(), arg.string().optional(), arg.bool().optional()],
      run: async (ctx, id, content, returnId) => {
        const { client, container } = discord(ctx)
        if (content) container.content = content
        const payload = container.payload()
        if (!payload) return undefined
        container.content = ""
        container.embeds = []
        container.components = []
        const channel = await dmChannel(ctx, contextUser(ctx, "$sendDM", id))
        const files = container.files.splice(0)
        const sent = await client.rest.request<APIMessage>(
          "POST",
          `/channels/${channel.id}/messages`,
          payload,
          undefined,
          files,
        )
        return returnId ? sent.id : undefined
      },
    }),
    defineFunction({
      name: "$userExists",
      args: [arg.string()],
      run: async (ctx, id) => ID.test(id) && ok(discord(ctx).client.fetchUser(id)),
    }),
    defineFunction({
      name: "$userReferenceID",
      brackets: false,
      args: [arg.string(), arg.string()],
      run: async (ctx, channel, messageId) => {
        const { client, message } = discord(ctx)
        const ch = contextChannel(ctx, "$userReferenceID", channel)
        const source = messageId
          ? await client.rest.request<APIMessage>("GET", `/channels/${ch}/messages/${messageId}`)
          : message
        if (source?.referenced_message) return source.referenced_message.author.id
        const ref = source?.message_reference?.message_id
        if (!ref) return null
        return (await client.rest.request<APIMessage>("GET", `/channels/${ch}/messages/${ref}`)).author.id
      },
    }),
    defineFunction({
      name: "$userIDs",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, sep) => join([...knownUsers(discord(ctx).client).keys()], sep),
    }),
    defineFunction({
      name: "$randomUserID",
      run: (ctx) => {
        const ids = [...knownUsers(discord(ctx).client).keys()]
        return ids[Math.floor(Math.random() * ids.length)] ?? null
      },
    }),
    defineFunction({
      name: "$userCount",
      run: (ctx) => [...discord(ctx).client.cache.guilds.values()].reduce((n, g) => n + (g.member_count ?? 0), 0),
    }),
    defineFunction({
      name: "$userBanner",
      brackets: false,
      args: [arg.string(), arg.number().optional(), arg.string().optional()],
      run: async (ctx, id, size, ext) => {
        let user = await loadUser(ctx, "$userBanner", id)
        if (!user.banner) user = await discord(ctx).client.rest.request<User>("GET", `/users/${user.id}`)
        return user.banner ? cdn(`banners/${user.id}`, user.banner, size || 2048, ext) : null
      },
    }),
    image("$userAvatar", userAvatar, 2048),
    image(
      "$userAvatarDecoration",
      (u, size, ext) =>
        u.avatar_decoration_data ? cdn("avatar-decoration-presets", u.avatar_decoration_data.asset, size, ext) : null,
      2048,
    ),
    image("$userGuildBadge", (u, size, ext) => {
      const g = u.primary_guild
      return g?.badge && g.identity_guild_id ? cdn(`guild-tag-badges/${g.identity_guild_id}`, g.badge, size, ext) : null
    }),
    defineFunction({
      name: "$userBadges",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, id, sep) => join(flagNames(UserFlags, flags(await loadUser(ctx, "$userBadges", id))), sep),
    }),
    getter("$discriminator", (u) => u.discriminator),
    getter("$isBot", (u) => u.bot === true),
    getter("$isBotVerified", (u) => flagNames(UserFlags, flags(u)).includes("VerifiedBot")),
    getter("$userAccentColor", (u) => hex(u.accent_color)),
    getter("$userCreatedAt", (u) => snowflakeTime(u.id)),
    getter("$userDefaultAvatar", defaultAvatar),
    getter("$userDisplayName", (u) => u.global_name ?? u.username),
    getter("$userGlobalName", (u) => u.global_name ?? null),
    getter("$userGuildEnabled", (u) => u.primary_guild?.identity_enabled ?? null),
    getter("$userGuildID", (u) => u.primary_guild?.identity_guild_id ?? null),
    getter("$userGuildTag", (u) => u.primary_guild?.tag ?? null),
    getter("$userRawData", (u) => u as unknown as Out),
    getter("$userTag", (u) =>
      u.discriminator && u.discriminator !== "0" ? `${u.username}#${u.discriminator}` : u.username,
    ),
    getter("$userURL", (u) => `https://discord.com/users/${u.id}`),
  ],
})
