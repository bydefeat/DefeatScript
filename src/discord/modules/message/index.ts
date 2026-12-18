import { Buffer } from "node:buffer"
import { setTimeout as sleep } from "node:timers/promises"
import type { APIEmbed, APIMessage, APIUser } from "discord-api-types/v10"
import {
  arg,
  type Ctx,
  DefeatError,
  defineFunction,
  defineModule,
  guardedFetch,
  readBody,
  then,
  type Value,
} from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import type { DefeatClient } from "@/discord/client"
import { forEdit } from "@/discord/container"
import { auditReason, contextChannel, contextGuild, contextMessageId, discord } from "@/discord/data"
import { resetContainer } from "@/discord/shared/channel"
import {
  count,
  findMessage,
  loadFile,
  type Message,
  messageTarget,
  nameOf,
  ok,
  reactionKey,
  sameEmoji,
} from "@/discord/shared/message"
import {
  AttachmentFlags,
  componentProps,
  embedProps,
  MessageFlags,
  MessageType,
  messageProps,
  messageURL,
  pollProps,
  reactionProps,
  stickerURL,
  type Theme,
  themeProps,
} from "@/discord/shared/message-props"
import { flagNames, list, plain, snowflakeTime } from "@/discord/views"

const opt = () => arg.string().optional()
const ids = [opt(), opt()] as const

const read = (name: string, get: (m: Message, ctx: Ctx) => Value | undefined) =>
  defineFunction({
    name,
    brackets: false,
    args: ids,
    run: (ctx, c, m) => then(findMessage(ctx, name, c, m), (msg) => get(msg, ctx)),
  })

const act = (
  name: string,
  send: (client: DefeatClient, channel: string, id: string, reason?: Record<string, string>) => Promise<unknown>,
) =>
  defineFunction({
    name,
    brackets: false,
    args: ids,
    run: (ctx, c, m) => {
      const [channel, id] = messageTarget(ctx, name, c, m)
      return ok(send(discord(ctx).client, channel, id, auditReason(undefined, ctx)))
    },
  })

const suppress = (name: string, on: boolean) =>
  defineFunction({
    name,
    brackets: false,
    args: ids,
    run: async (ctx, c, m) => {
      const [channel, id] = messageTarget(ctx, name, c, m)
      const msg = await findMessage(ctx, name, channel, id)
      const flags = on ? (msg.flags ?? 0) | 4 : (msg.flags ?? 0) & ~4
      return ok(discord(ctx).client.rest.request("PATCH", `/channels/${channel}/messages/${id}`, { flags }))
    },
  })

const args = (ctx: Ctx, index: number | undefined, end: number | undefined, words = discord(ctx).args) =>
  index === undefined ? words.join(" ") : end ? words.slice(index, end).join(" ") : words[index]

const TOP_LEVEL = [1, 9, 10, 12, 13, 14, 17]
const row = (components: Value[]) => ({ type: 1, components })
const isTop = (v: Value | undefined) => TOP_LEVEL.includes((v as { type?: number } | null)?.type ?? 0)

const fetchFiles = (ctx: Ctx, msg: Pick<APIMessage, "attachments">) =>
  Promise.all(
    msg.attachments.map(async (a) => {
      const res = await guardedFetch(a.url, {}, ctx.env.net, ctx.limits.signal)
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new DefeatError(`Could not download attachment ${a.filename} (HTTP ${res.status})`)
      }
      return { name: a.filename, data: await readBody(res, ctx.env.net.maxBytes) }
    }),
  )

const loadSnapshot = async (ctx: Ctx, msg: Partial<APIMessage>) => {
  const { container } = discord(ctx)
  if ((msg.flags ?? 0) & 32768) container.flags |= 32768
  container.embeds.push(...(msg.embeds ?? []))
  container.components.push(...(msg.components ?? []))
  container.files.push(...(await fetchFiles(ctx, { attachments: msg.attachments ?? [] })))
  const stickers = (msg.sticker_items ?? []).map((s) => s.id)
  if (stickers.length) container.extra.sticker_ids = [...((container.extra.sticker_ids as string[]) ?? []), ...stickers]
}

const SEARCH_FILTERS = new Set([
  "author_id",
  "author_type",
  "mentions",
  "mentions_role_id",
  "mention_everyone",
  "replied_to_user_id",
  "replied_to_message_id",
  "channel_id",
  "has",
  "pinned",
  "embed_type",
  "embed_provider",
  "link_hostname",
  "attachment_filename",
  "attachment_extension",
  "min_id",
  "max_id",
  "limit",
  "offset",
  "slop",
  "sort_by",
  "sort_order",
  "include_nsfw",
])
const SEARCH_TRIES = 3

type Search = { messages?: APIMessage[][]; total_results?: number; retry_after?: number }

const searchMessages = async (ctx: Ctx, fn: string, g: string | undefined, content: string, filters: string[] = []) => {
  const query = new URLSearchParams(content ? { content } : {})
  for (const f of filters) {
    const at = f.indexOf("=")
    const key = f.slice(0, at).trim()
    if (!SEARCH_FILTERS.has(key))
      throw new DefeatError(`${fn}: expected filter=value with one of ${[...SEARCH_FILTERS].join(", ")}, got "${f}"`)
    query.append(key, f.slice(at + 1).trim())
  }
  const path = `/guilds/${contextGuild(ctx, fn, g)}/messages/search?${query}`
  for (let tries = 1; ; tries++) {
    const res = await discord(ctx).client.rest.request<Search>("GET", path)
    if (res?.messages) return { messages: res.messages.flat(), total: res.total_results ?? 0 }
    if (tries >= SEARCH_TRIES)
      throw new DefeatError(`${fn}: Discord is still indexing this server's messages, try again later`)
    await sleep(Math.min(res?.retry_after || 1, 10) * 1000, undefined, { signal: ctx.limits.signal })
  }
}

const unicodeSets: string = "gv"
const EMOJI_SEQUENCE = new RegExp(String.raw`<a?:\w+:(\d+)>|\p{RGI_Emoji}`, unicodeSets)

export default defineModule({
  name: "message",
  functions: [
    defineFunction({
      name: "$message",
      brackets: false,
      args: [arg.number(), arg.number().optional()],
      run: (ctx, index, end) => args(ctx, index, end),
    }),
    defineFunction({
      name: "$noMentionMessage",
      brackets: false,
      args: [arg.number(), arg.number().optional()],
      run: (ctx, index, end) => {
        const words = discord(ctx)
          .args.join(" ")
          .replace(/<(?:@[&!]?|#)\d{16,23}>/g, "")
          .trim()
          .split(/ +/)
        return args(ctx, index, end, words)
      },
    }),
    defineFunction({
      name: "$messageSlice",
      args: [arg.number().optional(), arg.number().optional()],
      run: (ctx, start, end) => discord(ctx).args.slice(start, end).join(" "),
    }),
    defineFunction({
      name: "$messageID",
      run: (ctx) => contextMessageId(ctx),
    }),
    read("$messageContent", (m) => m.content),
    read("$messageCreatedAt", (m) => snowflakeTime(m.id)),
    read("$messageEditedAt", (m) => (m.edited_timestamp ? Date.parse(m.edited_timestamp) : null)),
    read("$messageLink", (m, ctx) =>
      messageURL({ ...m, guild_id: m.guild_id ?? discord(ctx).client.cache.channels.get(m.channel_id)?.guild_id }),
    ),
    read("$messageRawData", (m) => plain(m)),
    read("$messageReferenceID", (m) => m.message_reference?.message_id),
    read("$messageAttachmentCount", (m) => m.attachments.length),
    read("$messageStickerCount", (m) => m.sticker_items?.length ?? 0),
    read("$messageType", (m) => nameOf(MessageType, m.type)),
    read("$messageWebhookID", (m) => m.webhook_id),
    read("$hasComponents", (m) => !!m.components?.length),
    read("$hasEmbeds", (m) => !!m.embeds?.length),
    read("$hasSnapshots", (m) => !!m.message_snapshots?.length),
    read("$isPinned", (m) => m.pinned),
    defineFunction({
      name: "$messageAttachment",
      brackets: false,
      args: [opt(), opt(), arg.number()],
      run: (ctx, c, m, i) =>
        then(findMessage(ctx, "$messageAttachment", c, m), (msg) => msg.attachments.at(i ?? 0)?.url),
    }),
    defineFunction({
      name: "$messageAttachmentFlags",
      brackets: false,
      args: [opt(), opt(), arg.number(), opt()],
      run: (ctx, c, m, i, sep) =>
        then(findMessage(ctx, "$messageAttachmentFlags", c, m), (msg) =>
          list(flagNames(AttachmentFlags, msg.attachments.at(i ?? 0)?.flags), sep),
        ),
    }),
    defineFunction({
      name: "$messageAttachments",
      brackets: false,
      args: [opt(), opt(), opt()],
      run: (ctx, c, m, sep) =>
        then(findMessage(ctx, "$messageAttachments", c, m), (msg) =>
          list(
            msg.attachments.map((a) => a.url),
            sep,
          ),
        ),
    }),
    defineFunction({
      name: "$messageEmojis",
      brackets: false,
      args: [opt(), opt(), opt(), arg.bool().optional()],
      run: (ctx, c, m, sep, returnIds) =>
        then(findMessage(ctx, "$messageEmojis", c, m), (msg) =>
          list(
            [...msg.content.matchAll(EMOJI_SEQUENCE)].map((x) => x[returnIds ? 1 : 0]).filter((x): x is string => !!x),
            sep,
          ),
        ),
    }),
    defineFunction({
      name: "$messageFlags",
      brackets: false,
      args: [opt(), opt(), opt()],
      run: (ctx, c, m, sep) =>
        then(findMessage(ctx, "$messageFlags", c, m), (msg) => list(flagNames(MessageFlags, msg.flags), sep)),
    }),
    defineFunction({
      name: "$messageSticker",
      brackets: false,
      args: [opt(), opt(), arg.number()],
      run: (ctx, c, m, i) =>
        then(findMessage(ctx, "$messageSticker", c, m), (msg) => {
          const s = msg.sticker_items?.at(i ?? 0)
          return s ? stickerURL(s) : undefined
        }),
    }),
    defineFunction({
      name: "$messageStickers",
      brackets: false,
      args: [opt(), opt(), opt(), arg.enum(["id", "url"]).optional()],
      run: (ctx, c, m, sep, type) =>
        then(findMessage(ctx, "$messageStickers", c, m), (msg) =>
          list(
            (msg.sticker_items ?? []).map((s) => (type === "id" ? s.id : stickerURL(s))),
            sep,
          ),
        ),
    }),
    defineFunction({
      name: "$messageExists",
      args: [arg.string(), arg.string()],
      run: async (ctx, c, id) =>
        /^\d{16,23}$/.test(id) &&
        ok(
          discord(ctx).client.rest.request(
            "GET",
            `/channels/${contextChannel(ctx, "$messageExists", c)}/messages/${id}`,
          ),
        ),
    }),
    defineFunction({
      name: "$getMessage",
      args: [arg.string(), arg.string(), arg.enum(Object.keys(messageProps)).optional(), opt()],
      run: (ctx, c, m, prop, sep) =>
        then(findMessage(ctx, "$getMessage", c, m), (msg) =>
          prop ? messageProps[prop]?.(msg, sep, discord(ctx).client.user?.id) : plain(msg),
        ),
    }),
    defineFunction({
      name: "$getSnapshots",
      brackets: false,
      args: [opt(), opt(), arg.number().optional(), arg.enum(Object.keys(messageProps)).optional(), opt()],
      run: (ctx, c, m, i, prop, sep) =>
        then(findMessage(ctx, "$getSnapshots", c, m), (msg) => {
          const snaps = (msg.message_snapshots ?? []).map((s) => s.message)
          if (i === undefined) return plain(snaps)
          return prop ? messageProps[prop]?.(snaps[i], sep, undefined) : plain(snaps[i] ?? null)
        }),
    }),
    defineFunction({
      name: "$getEmbeds",
      brackets: false,
      args: [
        opt(),
        opt(),
        arg.number().optional(),
        arg.enum(Object.keys(embedProps)).optional(),
        arg.number().optional(),
      ],
      run: (ctx, c, m, i, prop, field) =>
        then(findMessage(ctx, "$getEmbeds", c, m), (msg) => {
          if (i === undefined) return plain(msg.embeds)
          return prop ? embedProps[prop]?.(msg.embeds[i], field) : plain(msg.embeds[i] ?? null)
        }),
    }),
    defineFunction({
      name: "$getComponents",
      brackets: false,
      args: [
        opt(),
        opt(),
        arg.number().optional(),
        arg.number().optional(),
        arg.enum(Object.keys(componentProps)).optional(),
        opt(),
        arg.number().optional(),
        arg.enum(Object.keys(componentProps)).optional(),
      ],
      run: (ctx, c, m, rowIndex, i1, p1, sep, i2, p2) =>
        then(findMessage(ctx, "$getComponents", c, m), (msg) => {
          const v2 = !!((msg.flags ?? 0) & 32768)
          const rows = (msg.components ?? []) as unknown as Record<string, unknown>[]
          if (rowIndex === undefined) return plain(v2 ? rows : rows.map((r) => r.components))
          const r = rows[rowIndex]
          const comps = r?.components as Record<string, unknown>[] | undefined
          const comp = i1 === undefined ? undefined : comps?.[i1]
          if (!p1) return plain(comp ?? (v2 ? r : comps) ?? null)
          const c1 = comp ?? r
          if (p1 !== "components" && p1 !== "accessory") return componentProps[p1]?.(c1, sep)
          const inner = (p1 === "accessory" ? c1?.accessory : c1?.components) as
            | Record<string, unknown>
            | Record<string, unknown>[]
            | undefined
          const c2 = Array.isArray(inner) ? (i2 === undefined ? undefined : inner[i2]) : inner
          return p2 ? componentProps[p2]?.(c2, sep) : plain(c2 ?? inner ?? null)
        }),
    }),
    defineFunction({
      name: "$getMessageClientTheme",
      args: [arg.string(), arg.string(), arg.enum(Object.keys(themeProps)), opt()],
      run: (ctx, c, m, prop, sep) =>
        then(findMessage(ctx, "$getMessageClientTheme", c, m), (msg) =>
          themeProps[prop]?.((msg as { shared_client_theme?: Theme }).shared_client_theme, sep),
        ),
    }),
    defineFunction({
      name: "$getPoll",
      brackets: false,
      args: [opt(), opt(), arg.enum(Object.keys(pollProps))],
      run: (ctx, c, m, prop) =>
        then(findMessage(ctx, "$getPoll", c, m), (msg) =>
          msg.poll ? (prop ? pollProps[prop]?.(msg.poll) : plain(msg.poll)) : null,
        ),
    }),
    defineFunction({
      name: "$getMessageReactions",
      brackets: false,
      args: [opt(), opt(), arg.enum(Object.keys(reactionProps)).optional(), opt()],
      run: async (ctx, c, m, prop, sep) => {
        const [channel, id] = messageTarget(ctx, "$getMessageReactions", c, m)
        const msg = await discord(ctx).client.rest.request<APIMessage>("GET", `/channels/${channel}/messages/${id}`)
        return list(
          (msg.reactions ?? []).map((r) => reactionProps[prop ?? "emoji"]?.(r, sep, undefined) ?? null),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$getMessageReactionCount",
      args: [arg.string(), arg.string(), arg.string(), arg.enum(["normal", "burst"]).optional()],
      run: (ctx, c, m, emoji, type) =>
        then(findMessage(ctx, "$getMessageReactionCount", c, m), (msg) => {
          const r = msg.reactions?.find((x) => sameEmoji(x.emoji, emoji))
          return type ? (r?.count_details[type as "normal" | "burst"] ?? 0) : (r?.count ?? 0)
        }),
    }),
    defineFunction({
      name: "$getMessageReactionUsers",
      args: [arg.string(), arg.string(), arg.string(), opt()],
      run: async (ctx, c, m, emoji, sep) => {
        const [channel, id] = messageTarget(ctx, "$getMessageReactionUsers", c, m)
        const users: string[] = []
        for (let after = ""; ; ) {
          const page = await discord(ctx).client.rest.request<APIUser[]>(
            "GET",
            `/channels/${channel}/messages/${id}/reactions/${reactionKey(emoji)}?limit=100${after && `&after=${after}`}`,
          )
          users.push(...page.map((u) => u.id))
          if (page.length < 100) break
          after = page[page.length - 1]?.id ?? ""
        }
        return list(users, sep)
      },
    }),
    defineFunction({
      name: "$searchMessages",
      args: [
        arg.string(),
        arg.string(),
        arg.enum(Object.keys(messageProps)).optional(),
        opt(),
        arg.string().rest().optional(),
      ],
      run: async (ctx, g, content, prop, sep, filters) => {
        const { messages } = await searchMessages(ctx, "$searchMessages", g, content, filters)
        const bot = discord(ctx).client.user?.id
        return list(
          messages.map((m) => messageProps[prop ?? "id"]?.(m, sep, bot) ?? null),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$searchMessagesCount",
      args: [arg.string(), arg.string(), arg.string().rest().optional()],
      run: async (ctx, g, content, filters) =>
        (await searchMessages(ctx, "$searchMessagesCount", g, content, filters)).total,
    }),
    defineFunction({
      name: "$reply",
      brackets: false,
      args: [opt(), opt(), arg.bool().optional()],
      run: (ctx, c, m, disablePing) => {
        const { container } = discord(ctx)
        const [channel, id] = messageTarget(ctx, "$reply", c, m)
        container.replyTo = id
        container.replyChannel = channel
        container.replyPing = !disablePing
      },
    }),
    defineFunction({
      name: "$silent",
      run: (ctx) => {
        discord(ctx).container.flags |= MessageFlags.SuppressNotifications as number
      },
    }),
    defineFunction({
      name: "$tts",
      run: (ctx) => {
        discord(ctx).container.extra.tts = true
      },
    }),
    defineFunction({
      name: "$sticker",
      args: [arg.string()],
      run: (ctx, id) => {
        const { extra } = discord(ctx).container
        extra.sticker_ids = [...((extra.sticker_ids as string[]) ?? []), id]
      },
    }),
    defineFunction({
      name: "$deleteIn",
      args: [arg.string()],
      run: (ctx, duration) => {
        Object.assign(discord(ctx).container, { deleteIn: parseDuration(duration) })
      },
    }),
    defineFunction({
      name: "$attachment",
      args: [arg.string(), arg.string(), arg.bool().optional(), opt(), opt(), opt()],
      run: async (ctx, src, name, asText, encoding, description) => {
        const data = asText
          ? new Uint8Array(Buffer.from(src, (encoding || "utf-8") as BufferEncoding))
          : (await loadFile(ctx, src)).data
        discord(ctx).container.files.push({ name, data, description: description || undefined })
      },
    }),
    defineFunction({
      name: "$loadEmbeds",
      args: [arg.any()],
      run: (ctx, json) => {
        const data = typeof json === "string" ? (JSON.parse(json) as Value) : json
        const items = Array.isArray(data) ? data : [data]
        items.forEach((e, i) => {
          if (!e || typeof e !== "object" || Array.isArray(e))
            throw new DefeatError(`$loadEmbeds: embed ${i + 1} is not an object`)
        })
        discord(ctx).container.embeds.push(...(items as APIEmbed[]))
      },
    }),
    defineFunction({
      name: "$loadComponents",
      args: [arg.any()],
      run: (ctx, json) => {
        const data = typeof json === "string" ? (JSON.parse(json) as Value) : json
        const items: Value[] = Array.isArray(data)
          ? Array.isArray(data[0])
            ? data.map((r) => row(r as Value[]))
            : isTop(data[0])
              ? [...data]
              : [row([...data])]
          : [isTop(data) ? data : row([data])]
        discord(ctx).container.components.push(...items)
      },
    }),
    defineFunction({
      name: "$fetchEmbeds",
      brackets: false,
      args: [opt(), opt(), arg.number().optional()],
      run: (ctx, c, m, i) =>
        then(findMessage(ctx, "$fetchEmbeds", c, m), (msg) => {
          const embeds = i === undefined ? msg.embeds : msg.embeds.slice(i, i + 1)
          discord(ctx).container.embeds.push(...embeds)
        }),
    }),
    defineFunction({
      name: "$fetchComponents",
      brackets: false,
      args: ids,
      run: (ctx, c, m) =>
        then(findMessage(ctx, "$fetchComponents", c, m), (msg) => {
          const { container } = discord(ctx)
          container.components = [...(msg.components ?? [])]
          if ((msg.flags ?? 0) & 32768) container.flags |= 32768
        }),
    }),
    defineFunction({
      name: "$fetchResponse",
      brackets: false,
      args: ids,
      run: async (ctx, c, m) => {
        const { content: _, ...rest } = await findMessage(ctx, "$fetchResponse", c, m)
        await loadSnapshot(ctx, rest)
      },
    }),
    defineFunction({
      name: "$fetchSnapshot",
      brackets: false,
      args: [opt(), opt(), arg.number().optional()],
      run: async (ctx, c, m, i) => {
        const snap = (await findMessage(ctx, "$fetchSnapshot", c, m)).message_snapshots?.at(i ?? 0)?.message
        if (!snap) return
        discord(ctx).container.content = snap.content
        await loadSnapshot(ctx, snap)
      },
    }),
    defineFunction({
      name: "$fetchMessage",
      brackets: false,
      args: ids,
      run: async (ctx, c, m) => {
        const [channel, id] = messageTarget(ctx, "$fetchMessage", c, m)
        const fresh = await discord(ctx).client.rest.request<APIMessage>("GET", `/channels/${channel}/messages/${id}`)
        const { message } = discord(ctx)
        if (message?.id === fresh.id) Object.assign(message, fresh)
      },
    }),
    defineFunction({
      name: "$editMessage",
      args: [arg.string(), arg.string(), opt()],
      run: (ctx, c, m, content) => {
        const { container, client } = discord(ctx)
        const [channel, id] = messageTarget(ctx, "$editMessage", c, m)
        if (content) container.content = content
        const { message_reference: _, ...body } = container.payload() ?? {}
        const files = container.files
        resetContainer(ctx)
        return ok(client.rest.request("PATCH", `/channels/${channel}/messages/${id}`, forEdit(body), undefined, files))
      },
    }),
    defineFunction({
      name: "$deleteMessage",
      args: [arg.string(), arg.string().rest()],
      run: async (ctx, c, messages) => {
        const { client } = discord(ctx)
        const channel = contextChannel(ctx, "$deleteMessage", c)
        const unique = [...new Set(messages)]
        const reason = auditReason(undefined, ctx)
        let n = 0
        for (let i = 0; i < unique.length; i += 100) {
          const chunk = unique.slice(i, i + 100)
          if (chunk.length === 1)
            n += await count(chunk, (id) =>
              client.rest.request("DELETE", `/channels/${channel}/messages/${id}`, undefined, reason),
            )
          else if (
            await ok(
              client.rest.request("POST", `/channels/${channel}/messages/bulk-delete`, { messages: chunk }, reason),
            )
          )
            n += chunk.length
        }
        return n
      },
    }),
    defineFunction({
      name: "$forwardMessage",
      args: [arg.string(), arg.string(), opt()],
      run: (ctx, c, m, target) => {
        const [channel, id] = messageTarget(ctx, "$forwardMessage", c, m)
        const to = target || discord(ctx).container.channel || discord(ctx).message?.channel_id || channel
        return ok(
          discord(ctx).client.rest.request("POST", `/channels/${to}/messages`, {
            message_reference: { type: 1, message_id: id, channel_id: channel },
          }),
        )
      },
    }),
    defineFunction({
      name: "$addMessageReactions",
      args: [arg.string(), arg.string(), arg.string().rest()],
      run: (ctx, c, m, emojis) => {
        const [channel, id] = messageTarget(ctx, "$addMessageReactions", c, m)
        return count(emojis, (e) =>
          discord(ctx).client.rest.request(
            "PUT",
            `/channels/${channel}/messages/${id}/reactions/${reactionKey(e)}/@me`,
          ),
        )
      },
    }),
    defineFunction({
      name: "$deleteUserMessageReaction",
      args: [arg.string(), arg.string(), arg.string(), arg.string()],
      run: (ctx, c, m, emoji, user) => {
        const [channel, id] = messageTarget(ctx, "$deleteUserMessageReaction", c, m)
        const path = `/channels/${channel}/messages/${id}/reactions/${reactionKey(emoji)}/${user === discord(ctx).client.user?.id ? "@me" : user}`
        return ok(discord(ctx).client.rest.request("DELETE", path))
      },
    }),
    act("$deleteAllMessageReactions", (client, c, m) =>
      client.rest.request("DELETE", `/channels/${c}/messages/${m}/reactions`),
    ),
    act("$pinMessage", (client, c, m, reason) =>
      client.rest.request("PUT", `/channels/${c}/messages/pins/${m}`, undefined, reason),
    ),
    act("$unpinMessage", (client, c, m, reason) =>
      client.rest.request("DELETE", `/channels/${c}/messages/pins/${m}`, undefined, reason),
    ),
    act("$publishMessage", (client, c, m) => client.rest.request("POST", `/channels/${c}/messages/${m}/crosspost`)),
    act("$removeAttachments", (client, c, m) =>
      client.rest.request("PATCH", `/channels/${c}/messages/${m}`, { attachments: [] }),
    ),
    suppress("$suppressEmbeds", true),
    suppress("$unsuppressEmbeds", false),
  ],
})
