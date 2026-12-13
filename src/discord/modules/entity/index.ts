import type { APIGuildMember, APIUser } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, type Value } from "@/core"
import { contextChannel, contextGuild, contextUser, currentMessage, discord } from "@/discord/data"

const CDN = "https://cdn.discordapp.com"
const EPOCH = 1420070400000n

export const snowflakeTime = (id: string) => Number((BigInt(id) >> 22n) + EPOCH)

const plain = (v: unknown) => v as Value

export const userView = (u: APIUser) =>
  plain({
    ...u,
    mention: `<@${u.id}>`,
    tag: u.discriminator && u.discriminator !== "0" ? `${u.username}#${u.discriminator}` : u.username,
    displayName: u.global_name ?? u.username,
    avatarURL: u.avatar
      ? `${CDN}/avatars/${u.id}/${u.avatar}.${u.avatar.startsWith("a_") ? "gif" : "png"}?size=1024`
      : `${CDN}/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`,
    createdAt: snowflakeTime(u.id),
    bot: u.bot === true,
  })

const memberView = (m: APIGuildMember, guildId: string) =>
  plain({
    ...m,
    guild_id: guildId,
    id: m.user?.id ?? null,
    user: m.user ? userView(m.user) : null,
    displayName: m.nick ?? m.user?.global_name ?? m.user?.username ?? null,
    mention: m.user ? `<@${m.user.id}>` : null,
    joinedAt: Date.parse(m.joined_at ?? ""),
  })

const entity = (name: string, load: (ctx: Ctx, id: string | undefined) => unknown) =>
  defineFunction({ name, args: [arg.string().optional()], run: (ctx, id) => load(ctx, id || undefined) as Value })

export default defineModule({
  name: "entity",
  functions: [
    defineFunction({ name: "$event", run: (ctx) => plain(discord(ctx).event ?? null) }),
    defineFunction({ name: "$messageData", run: (ctx) => plain(currentMessage(ctx, "$messageData")) }),
    entity("$user", async (ctx, id) => userView(await discord(ctx).client.fetchUser(contextUser(ctx, "$user", id)))),
    entity("$guild", async (ctx, id) => {
      const guild = await discord(ctx).client.fetchGuild(contextGuild(ctx, "$guild", id))
      return plain({
        ...guild,
        iconURL: guild.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.png?size=1024` : null,
        createdAt: snowflakeTime(guild.id),
        memberCount: guild.member_count ?? guild.approximate_member_count ?? null,
      })
    }),
    entity("$channel", async (ctx, id) => {
      const channel = await discord(ctx).client.fetchChannel(contextChannel(ctx, "$channel", id))
      return plain({ ...channel, mention: `<#${channel.id}>`, createdAt: snowflakeTime(channel.id) })
    }),
    defineFunction({
      name: "$member",
      args: [arg.string().optional(), arg.string().optional()],
      run: async (ctx, userId, guildId) => {
        const guild = contextGuild(ctx, "$member", guildId)
        const user = contextUser(ctx, "$member", userId)
        return memberView(await discord(ctx).client.fetchMember(guild, user), guild)
      },
    }),
    defineFunction({
      name: "$role",
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, roleId, guildId) => {
        const guild = await discord(ctx).client.fetchGuild(contextGuild(ctx, "$role", guildId))
        const role = guild.roles.find((r) => r.id === roleId || r.name === roleId)
        if (!role) throw new DefeatError(`Role "${roleId}" not found`)
        return plain({ ...role, mention: `<@&${role.id}>`, hexColor: `#${role.color.toString(16).padStart(6, "0")}` })
      },
    }),
    defineFunction({
      name: "$mentioned",
      args: [arg.number().optional()],
      run: (ctx, index) => currentMessage(ctx, "$mentioned").mentions[index ?? 0]?.id ?? null,
    }),
    defineFunction({ name: "$clientID", run: (ctx) => discord(ctx).client.user?.id ?? null }),
    defineFunction({ name: "$guildCount", run: (ctx) => discord(ctx).client.cache.guilds.size }),
  ],
})
