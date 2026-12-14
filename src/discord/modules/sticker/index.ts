import type { APISticker } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, type MaybePromise, then, type Value } from "@/core"
import { auditReason, contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { count, loadFile, nameOf, ok } from "@/discord/shared/message"
import { stickerURL } from "@/discord/shared/message-props"
import { plain, snowflakeTime } from "@/discord/views"

const FORMAT: Record<string, number> = { PNG: 1, APNG: 2, Lottie: 3, GIF: 4 }
const TYPE: Record<string, number> = { Standard: 1, Guild: 2 }

const findSticker = (ctx: Ctx, fn: string, id?: string): MaybePromise<APISticker> => {
  const { client, event } = discord(ctx)
  if (!id) {
    if (event && typeof event === "object" && "format_type" in event) return event as APISticker
    throw new DefeatError(`${fn} needs a sticker, pass a sticker ID`)
  }
  for (const g of client.cache.guilds.values()) {
    const s = g.stickers?.find((x) => x.id === id)
    if (s) return { ...s, guild_id: g.id }
  }
  return client.rest.request<APISticker>("GET", `/stickers/${id}`)
}

const getter = (name: string, get: (s: APISticker, ctx: Ctx) => MaybePromise<Value | undefined>) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string().optional()],
    run: (ctx, id) => then(findSticker(ctx, name, id), (s) => get(s, ctx)),
  })

const edit = async (ctx: Ctx, fn: string, id: string, body: Record<string, string | undefined>) => {
  const s = await findSticker(ctx, fn, id)
  return ok(
    discord(ctx).client.rest.request(
      "PATCH",
      `/guilds/${s.guild_id}/stickers/${s.id}`,
      body,
      auditReason(undefined, ctx),
    ),
  )
}

export default defineModule({
  name: "sticker",
  functions: [
    defineFunction({
      name: "$stickerID",
      run: (ctx) => then(findSticker(ctx, "$stickerID"), (s) => s.id),
    }),
    getter("$stickerAvailable", (s) => s.available ?? null),
    getter("$stickerCreatedAt", (s) => snowflakeTime(s.id)),
    getter("$stickerDescription", (s) => s.description),
    getter("$stickerFormat", (s) => nameOf(FORMAT, s.format_type)),
    getter("$stickerGuildID", (s) => s.guild_id),
    getter("$stickerName", (s) => s.name),
    getter("$stickerPackID", (s) => s.pack_id),
    getter("$stickerRawData", (s) => plain(s)),
    getter("$stickerSortValue", (s) => s.sort_value),
    getter("$stickerTags", (s) => s.tags),
    getter("$stickerType", (s) => nameOf(TYPE, s.type)),
    getter("$stickerURL", (s) => stickerURL(s)),
    getter("$stickerOwnerID", (s, ctx) => {
      if (s.user || !s.guild_id) return s.user?.id
      return discord(ctx)
        .client.rest.request<APISticker>("GET", `/guilds/${s.guild_id}/stickers/${s.id}`)
        .then(
          (x) => x.user?.id,
          () => undefined,
        )
    }),
    defineFunction({
      name: "$addSticker",
      args: [arg.string(), arg.string(), arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, guild, src, name, tags, description) => {
        const file = await loadFile(ctx, src)
        const form = new FormData()
        form.append("name", name)
        form.append("tags", tags)
        form.append("description", description ?? "")
        form.append(
          "file",
          new Blob([file.data as BlobPart], { type: file.type }),
          `sticker.${file.type.split(/[/;]/)[1]}`,
        )
        const s = await discord(ctx)
          .client.rest.request<APISticker>(
            "POST",
            `/guilds/${contextGuild(ctx, "$addSticker", guild)}/stickers`,
            form,
            auditReason(undefined, ctx),
          )
          .catch(failed(undefined))
        return s?.id
      },
    }),
    defineFunction({
      name: "$deleteStickers",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, guild, ids) =>
        count(ids, (id) =>
          discord(ctx).client.rest.request(
            "DELETE",
            `/guilds/${contextGuild(ctx, "$deleteStickers", guild)}/stickers/${id}`,
            undefined,
            auditReason(undefined, ctx),
          ),
        ),
    }),
    defineFunction({
      name: "$editSticker",
      args: [arg.string(), arg.string().optional(), arg.string().optional(), arg.string().optional().rest()],
      run: (ctx, id, name, description, tags) =>
        edit(ctx, "$editSticker", id, {
          name: name || undefined,
          description: description || undefined,
          tags: tags.filter(Boolean).join(" ") || undefined,
        }),
    }),
    defineFunction({
      name: "$setStickerName",
      args: [arg.string(), arg.string()],
      run: (ctx, id, name) => edit(ctx, "$setStickerName", id, { name }),
    }),
    defineFunction({
      name: "$setStickerDescription",
      args: [arg.string(), arg.string()],
      run: (ctx, id, description) => edit(ctx, "$setStickerDescription", id, { description }),
    }),
    defineFunction({
      name: "$setStickerTags",
      args: [arg.string(), arg.string().rest()],
      run: (ctx, id, tags) => edit(ctx, "$setStickerTags", id, { tags: tags.join(" ") }),
    }),
  ],
})
