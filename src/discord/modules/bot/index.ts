import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  type APIApplication,
  type APIApplicationCommand,
  ApplicationCommandOptionType,
  ApplicationWebhookEventStatus,
  PermissionFlagsBits,
  TeamMemberMembershipState,
} from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import type { DefeatClient } from "@/discord/client"
import { loadCommands } from "@/discord/commands/loader"
import { contextGuild, contextUser, discord } from "@/discord/data"
import { syncCommands } from "@/discord/interactions"
import { CDN, snowflakeTime } from "@/discord/views"

const apps = new WeakMap<DefeatClient, Promise<APIApplication>>()

const fetchApp = (client: DefeatClient) => {
  const app = client.rest.request<APIApplication>("GET", "/applications/@me")
  apps.set(client, app)
  app.catch(() => apps.delete(client))
  return app
}

const application = (ctx: Ctx) => {
  const { client } = discord(ctx)
  return apps.get(client) ?? fetchApp(client)
}

const appField = (name: string, read: (app: APIApplication) => unknown) =>
  defineFunction({ name, run: async (ctx) => (read(await application(ctx)) ?? null) as string | number | null })

const list = (a: readonly string[] | undefined, sep?: string) => (a ? (sep === undefined ? a : a.join(sep)) : null)

const botId = (ctx: Ctx) => {
  const id = discord(ctx).client.user?.id
  if (!id) throw new DefeatError("The bot is not logged in")
  return id
}

const ok = (p: Promise<unknown>) =>
  p.then(
    () => true,
    () => false,
  )

const dataURI = async (url: string | undefined) => {
  if (!url) return null
  if (url.startsWith("data:")) return url
  const res = await fetch(url)
  if (!res.ok) throw new DefeatError(`Could not fetch image ${url}`)
  const type = res.headers.get("content-type") ?? "image/png"
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`
}

const editMe = (path: string, field: string) => (ctx: Ctx, url: string) =>
  ok(dataURI(url).then((v) => discord(ctx).client.rest.request("PATCH", path, { [field]: v })))

const editGuildMe = (field: string, image: boolean) => (ctx: Ctx, guild: string, value?: string) =>
  ok(
    (image ? dataURI(value) : Promise.resolve(value ?? null)).then((v) =>
      discord(ctx).client.rest.request("PATCH", `/guilds/${contextGuild(ctx, "$setBotGuild", guild)}/members/@me`, {
        [field]: v,
      }),
    ),
  )

const editApp = (ctx: Ctx, body: object) =>
  ok(
    discord(ctx)
      .client.rest.request<APIApplication>("PATCH", "/applications/@me", body)
      .then((a) => apps.set(discord(ctx).client, Promise.resolve(a))),
  )

const commandsPath = (ctx: Ctx, guild?: string) =>
  `/applications/${botId(ctx)}${guild ? `/guilds/${guild}` : ""}/commands`

const team = async (ctx: Ctx) => (await application(ctx)).team ?? null

let version: string | null | undefined
const packageVersion = () => {
  if (version !== undefined) return version
  version = null
  for (let dir = dirname(fileURLToPath(import.meta.url)); dir !== dirname(dir); dir = dirname(dir)) {
    const file = join(dir, "package.json")
    if (!existsSync(file)) continue
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: string; version?: string }
    if (pkg.name !== "@bydefeat/defeatscript") continue
    version = pkg.version ?? null
    break
  }
  return version
}

const ACTIVITIES = ["Playing", "Streaming", "Listening", "Watching", "Custom", "Competing"] as const

const optionalGuild = (ctx: Ctx) => {
  try {
    return contextGuild(ctx, "$shardID")
  } catch {
    return undefined
  }
}

export default defineModule({
  name: "bot",
  functions: [
    defineFunction({
      name: "$applicationCommandCount",
      brackets: false,
      args: [arg.string().optional(), arg.bool().optional()],
      run: async (ctx, guild, sub) => {
        const commands = await discord(ctx)
          .client.rest.request<APIApplicationCommand[]>("GET", commandsPath(ctx, guild))
          .catch(() => [])
        if (!sub) return commands.length
        return commands.reduce((n, c) => {
          const nested = (c.options ?? []).reduce(
            (m, o) =>
              o.type === ApplicationCommandOptionType.Subcommand
                ? m + 1
                : o.type === ApplicationCommandOptionType.SubcommandGroup
                  ? m + (o.options?.length ?? 0)
                  : m,
            0,
          )
          const grouped = (c.options ?? []).some(
            (o) =>
              o.type === ApplicationCommandOptionType.Subcommand ||
              o.type === ApplicationCommandOptionType.SubcommandGroup,
          )
          return n + (grouped ? nested : 1)
        }, 0)
      },
    }),
    defineFunction({
      name: "$applicationCommands",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, guild) =>
        (await discord(ctx)
          .client.rest.request<APIApplicationCommand[]>("GET", commandsPath(ctx, guild))
          .catch(() => null)) as never,
    }),
    defineFunction({
      name: "$botCount",
      run: (ctx) => [...discord(ctx).client.cache.users.values()].filter((u) => u.bot).length,
    }),
    appField("$botCustomInvite", (a) => a.custom_install_url),
    appField("$botDescription", (a) => a.description),
    defineFunction({ name: "$botDestroy", run: (ctx) => discord(ctx).client.destroy() }),
    defineFunction({ name: "$botID", run: (ctx) => discord(ctx).client.user?.id ?? null }),
    defineFunction({
      name: "$botInvite",
      brackets: false,
      args: [arg.string().rest()],
      run: async (ctx, perms) => {
        const app = await application(ctx)
        const bits = perms?.length
          ? perms
              .reduce((acc, p) => {
                const bit = (PermissionFlagsBits as Record<string, bigint>)[p]
                if (bit === undefined) throw new DefeatError(`Invalid permission "${p}"`)
                return acc | bit
              }, 0n)
              .toString()
          : (app.install_params?.permissions ?? "0")
        const scopes = app.install_params?.scopes.join(" ") ?? "bot"
        return `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: app.id, scope: scopes, permissions: bits })}`
      },
    }),
    defineFunction({
      name: "$botMutualGuilds",
      brackets: false,
      args: [arg.string(), arg.string().optional()],
      run: async (ctx, user, sep) => {
        const { client } = discord(ctx)
        const id = contextUser(ctx, "$botMutualGuilds", user)
        const found = await Promise.all(
          [...client.cache.guilds.keys()].map((g) =>
            client.fetchMember(g, id).then(
              () => g,
              () => null,
            ),
          ),
        )
        return list(
          found.filter((g) => g !== null),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$botOwnerID",
      brackets: false,
      args: [arg.bool().optional(), arg.string().optional()],
      run: async (ctx, all, sep) => {
        const app = await application(ctx)
        if (!app.team) return app.owner?.id ?? null
        return all
          ? list(
              app.team.members.map((m) => m.user.id),
              sep,
            )
          : app.team.owner_user_id
      },
    }),
    defineFunction({
      name: "$botTags",
      brackets: false,
      args: [arg.string().optional()],
      run: async (ctx, sep) => list((await application(ctx)).tags as string[] | undefined, sep),
    }),
    defineFunction({
      name: "$botTeamCreatedAt",
      run: async (ctx) => {
        const t = await team(ctx)
        return t ? snowflakeTime(t.id) : null
      },
    }),
    defineFunction({ name: "$botTeamID", run: async (ctx) => (await team(ctx))?.id ?? null }),
    defineFunction({
      name: "$botTeamIcon",
      brackets: false,
      args: [arg.number().optional(), arg.string().optional()],
      run: async (ctx, size, ext) => {
        const t = await team(ctx)
        return t?.icon ? `${CDN}/team-icons/${t.id}/${t.icon}.${ext || "png"}?size=${size || 2048}` : null
      },
    }),
    defineFunction({
      name: "$botTeamMembers",
      brackets: false,
      args: [arg.enum(["id", "role", "membership"]), arg.string().optional()],
      run: async (ctx, prop, sep) => {
        const t = await team(ctx)
        if (!t) return null
        return list(
          t.members.map((m) =>
            prop === "role"
              ? m.role
              : prop === "membership"
                ? (TeamMemberMembershipState[m.membership_state] ?? null)
                : m.user.id,
          ) as string[],
          sep,
        )
      },
    }),
    defineFunction({ name: "$botTeamName", run: async (ctx) => (await team(ctx))?.name ?? null }),
    defineFunction({ name: "$botToken", tier: "unsafe", run: (ctx) => discord(ctx).client.options.token }),
    appField("$botUserAuthorizationCount", (a) => a.approximate_user_authorization_count),
    appField("$botUserInstallCount", (a) => a.approximate_user_install_count),
    defineFunction({
      name: "$botWebhookEvents",
      brackets: false,
      args: [arg.string().optional()],
      run: async (ctx, sep) => list((await application(ctx)).event_webhooks_types, sep),
    }),
    appField("$botWebhookStatus", (a) =>
      a.event_webhooks_status ? ApplicationWebhookEventStatus[a.event_webhooks_status] : null,
    ),
    appField("$botWebhookURL", (a) => a.event_webhooks_url),
    defineFunction({
      name: "$deleteGlobalApplicationCommands",
      run: (ctx) => ok(discord(ctx).client.rest.request("PUT", commandsPath(ctx), [])),
    }),
    defineFunction({ name: "$extensionVersion", args: [arg.string()], run: () => null }),
    defineFunction({
      name: "$fetchApplication",
      run: async (ctx) => {
        await fetchApp(discord(ctx).client).catch(() => null)
      },
    }),
    defineFunction({
      name: "$hasExtension",
      args: [arg.string()],
      run: (ctx, name) => {
        const { extensions, functions } = discord(ctx).client.options
        return !!(
          extensions?.some((e) => e.name === name) || functions?.some((f) => f.name === name && "functions" in f)
        )
      },
    }),
    defineFunction({ name: "$ping", run: (ctx) => discord(ctx).client.ping }),
    defineFunction({ name: "$setBotAvatar", args: [arg.string()], run: editMe("/users/@me", "avatar") }),
    defineFunction({ name: "$setBotBanner", args: [arg.string()], run: editMe("/users/@me", "banner") }),
    defineFunction({
      name: "$setBotDescription",
      args: [arg.string()],
      run: (ctx, description) => editApp(ctx, { description }),
    }),
    defineFunction({
      name: "$setBotGuildAvatar",
      args: [arg.string(), arg.string().optional()],
      run: editGuildMe("avatar", true),
    }),
    defineFunction({
      name: "$setBotGuildBanner",
      args: [arg.string(), arg.string().optional()],
      run: editGuildMe("banner", true),
    }),
    defineFunction({
      name: "$setBotGuildDescription",
      args: [arg.string(), arg.string().optional()],
      run: editGuildMe("bio", false),
    }),
    defineFunction({
      name: "$setBotName",
      args: [arg.string()],
      run: (ctx, username) => ok(discord(ctx).client.rest.request("PATCH", "/users/@me", { username })),
    }),
    defineFunction({
      name: "$setBotTags",
      args: [arg.string().rest()],
      run: (ctx, tags) => editApp(ctx, { tags: tags.filter((t) => t.trim() !== "") }),
    }),
    defineFunction({
      name: "$setStatus",
      args: [arg.string(), arg.enum(ACTIVITIES), arg.string(), arg.string().optional(), arg.string().optional()],
      run: (ctx, status, type, name, state, url) => {
        const custom = type === "Custom"
        discord(ctx).client.gatewaySend(3, {
          since: null,
          afk: false,
          status: status.toLowerCase(),
          activities: [
            {
              name,
              type: ACTIVITIES.indexOf(type as (typeof ACTIVITIES)[number]),
              state: state || (custom ? name : undefined),
              url: url || undefined,
            },
          ],
        })
      },
    }),
    defineFunction({ name: "$shardCount", run: (ctx) => discord(ctx).client.shardCount }),
    defineFunction({
      name: "$shardID",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, guild) => {
        const id = guild || optionalGuild(ctx)
        return id ? discord(ctx).client.shardFor(id) : 0
      },
    }),
    defineFunction({
      name: "$shardStatus",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, shard) => {
        const g = discord(ctx).client.gateways.find((x) => x.shardId === Number(shard || 0))
        return g?.ready ? "Ready" : "Idle"
      },
    }),
    defineFunction({
      name: "$shardPing",
      brackets: false,
      args: [arg.number().optional()],
      run: (ctx, shard) => discord(ctx).client.gateways.find((x) => x.shardId === (shard ?? 0))?.ping ?? -1,
    }),
    defineFunction({
      name: "$updateApplicationCommands",
      run: async (ctx) => {
        await syncCommands(discord(ctx).client)
      },
    }),
    defineFunction({
      name: "$updateCommands",
      run: async (ctx) => {
        const { client } = discord(ctx)
        if (typeof client.options.commands !== "string") return
        const loaded = await loadCommands(client.options.commands)
        const kept = client.commands.filter((x) => !x.command.path)
        client.commands.splice(0, client.commands.length, ...kept)
        client.addCommands(...loaded)
      },
    }),
    defineFunction({
      name: "$uptime",
      run: (ctx) => {
        const readyAt = (discord(ctx).client as { readyAt?: number }).readyAt
        return readyAt ? Date.now() - readyAt : 0
      },
    }),
    defineFunction({ name: "$version", run: () => packageVersion() }),
  ],
})
