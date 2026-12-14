import { Buffer } from "node:buffer"
import { readFile } from "node:fs/promises"
import { extname } from "node:path"
import type { APIMessage } from "discord-api-types/v10"
import { type Ctx, DefeatError, guardedFetch, type MaybePromise, readBody, type Value } from "@/core"
import { contextChannel, contextMessageId, discord } from "@/discord/data"

export type Message = APIMessage & { guild_id?: string }

export const eventField = (ctx: Ctx, key: string): unknown =>
  (discord(ctx).event as Record<string, unknown> | undefined)?.[key]

export const messageTarget = (ctx: Ctx, fn: string, channel?: string, id?: string): [string, string] => {
  const message = id || contextMessageId(ctx)
  if (!message) throw new DefeatError(`${fn} needs a message, pass a message ID`)
  return [contextChannel(ctx, fn, channel), message]
}

export const findMessage = (ctx: Ctx, fn: string, channel?: string, id?: string): MaybePromise<Message> => {
  const { message, client, interaction } = discord(ctx)
  if (message && (!id || id === message.id)) return message
  // a component interaction carries the message its component is on
  const own = !message ? (interaction as { message?: Message } | undefined)?.message : undefined
  if (own?.id && (!id || id === own.id) && (!channel || channel === own.channel_id)) return own
  const [c, m] = messageTarget(ctx, fn, channel, id)
  return client.rest.request<Message>("GET", `/channels/${c}/messages/${m}`)
}

import { ok } from "@/discord/failures"

export { ok }

export const count = async (items: string[], each: (item: string) => Promise<unknown>) => {
  let n = 0
  for (const item of items) if (await ok(each(item))) n++
  return n
}

export const list = (items: Value[], sep?: string): Value => (sep === undefined ? items : items.join(sep))

export const nameOf = (map: Record<string, number>, v: number | undefined) =>
  Object.keys(map).find((k) => map[k] === v) ?? null

export const flagNames = (map: Record<string, number>, bits = 0) =>
  Object.keys(map).filter((k) => bits & (map[k] as number))

export const emojiText = (e: { id?: string | null; name?: string | null; animated?: boolean } | null | undefined) =>
  e ? (e.id ? `<${e.animated ? "a" : ""}:${e.name}:${e.id}>` : (e.name ?? "")) : null

export const reactionKey = (emoji: string) => encodeURIComponent(emoji.replace(/^<?(?:a?:)?(\w+:\d{16,23})>?$/, "$1"))

export const sameEmoji = (e: { id?: string | null; name?: string | null }, text: string) => {
  const id = text.match(/(\d{16,23})>?$/)?.[1]
  return id ? e.id === id : e.name === text
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
}

export const loadFile = async (ctx: Ctx, src: string): Promise<{ data: Uint8Array; type: string }> => {
  if (/^https?:\/\//.test(src)) {
    const res = await guardedFetch(src, {}, ctx.env.net, ctx.limits.signal)
    if (!res.ok) throw new DefeatError(`Could not download ${src} (${res.status})`)
    return { data: await readBody(res, ctx.env.net.maxBytes), type: res.headers.get("content-type") ?? "image/png" }
  }
  if (!discord(ctx).client.compileOptions.allowUnsafe)
    throw new DefeatError(`Reading local files needs allowUnsafe, use an http(s) URL instead of ${src}`)
  return { data: new Uint8Array(await readFile(src)), type: MIME[extname(src).toLowerCase()] ?? "image/jpeg" }
}

export const dataURI = async (ctx: Ctx, src: string) => {
  if (src.startsWith("data:")) return src
  const { data, type } = await loadFile(ctx, src)
  return `data:${type};base64,${Buffer.from(data).toString("base64")}`
}
