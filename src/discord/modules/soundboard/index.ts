import type { APISoundboardSound } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { contextChannel, contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { enumOf, ok, parseEmoji, toDataURI } from "@/discord/shared/channel"
import { pick, request, SoundProps } from "@/discord/shared/guild"
import { plain } from "@/discord/views"

type Sound = APISoundboardSound

const eventSound = (ctx: Ctx) => {
  const e = discord(ctx).event as Partial<Sound> | undefined
  return e?.sound_id ? (e as Sound) : undefined
}

const fetchSound = async (ctx: Ctx, fn: string, guild: string | undefined, id: string | undefined) => {
  if (!id) {
    const s = eventSound(ctx)
    if (!s) throw new DefeatError(`${fn} needs a sound ID`)
    return s
  }
  return discord(ctx).client.rest.request<Sound>(
    "GET",
    `/guilds/${contextGuild(ctx, fn, guild)}/soundboard-sounds/${id}`,
  )
}

const prop = (s: Sound, name: string) => pick(SoundProps, s, name)

const getter = (name: string, key: string) =>
  defineFunction({
    name,
    brackets: false,
    args: [arg.string(), arg.string()],
    run: async (ctx, guild, id) => prop(await fetchSound(ctx, name, guild, id), key),
  })

const emojiFields = (emoji: string | undefined) => {
  const e = parseEmoji(emoji)
  return e ? { emoji_id: e.id, emoji_name: e.id ? null : e.name } : {}
}

export default defineModule({
  name: "soundboard",
  functions: [
    defineFunction({
      name: "$createSoundboardSound",
      args: [
        arg.string(),
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.number().optional(),
        arg.string().optional(),
      ],
      run: async (ctx, guild, name, file, emoji, volume, reason) => {
        const sound = await request<Sound>(
          ctx,
          "POST",
          `/guilds/${contextGuild(ctx, "$createSoundboardSound", guild)}/soundboard-sounds`,
          { name, sound: await toDataURI(ctx, file), volume, ...emojiFields(emoji) },
          reason,
        ).catch(failed(undefined))
        return sound?.sound_id
      },
    }),
    defineFunction({
      name: "$deleteSoundboardSounds",
      args: [arg.string(), arg.string().rest()],
      run: async (ctx, guild, ids) => {
        const g = contextGuild(ctx, "$deleteSoundboardSounds", guild)
        let count = 0
        for (const id of ids) if (await ok(request(ctx, "DELETE", `/guilds/${g}/soundboard-sounds/${id}`))) count++
        return count
      },
    }),
    defineFunction({
      name: "$editSoundboardSound",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.number().optional(),
        arg.string().optional(),
      ],
      run: (ctx, guild, id, name, emoji, volume, reason) =>
        ok(
          request(
            ctx,
            "PATCH",
            `/guilds/${contextGuild(ctx, "$editSoundboardSound", guild)}/soundboard-sounds/${id}`,
            { name: name || undefined, volume, ...emojiFields(emoji) },
            reason,
          ),
        ),
    }),
    defineFunction({
      name: "$getSoundboardSound",
      brackets: false,
      args: [arg.string(), arg.string(), arg.enum(enumOf("SoundboardSoundProperty")).optional()],
      run: async (ctx, guild, id, key) => {
        const s = await fetchSound(ctx, "$getSoundboardSound", guild, id)
        return key ? prop(s, key) : plain(s)
      },
    }),
    defineFunction({
      name: "$sendSoundboardSound",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (ctx, channel, id, source) =>
        ok(
          request(
            ctx,
            "POST",
            `/channels/${contextChannel(ctx, "$sendSoundboardSound", channel)}/send-soundboard-sound`,
            {
              sound_id: id,
              source_guild_id: source ? contextGuild(ctx, "$sendSoundboardSound", source) : undefined,
            },
          ),
        ),
    }),
    getter("$soundAvailable", "available"),
    getter("$soundCreatedAt", "timestamp"),
    getter("$soundEmoji", "emoji"),
    getter("$soundName", "name"),
    getter("$soundURL", "url"),
    getter("$soundUserID", "userID"),
    getter("$soundVolume", "volume"),
    defineFunction({ name: "$soundGuildID", run: (ctx) => eventSound(ctx)?.guild_id }),
    defineFunction({
      name: "$soundID",
      brackets: false,
      args: [arg.string(), arg.string().rest()],
      run: async (ctx, guild, names) => {
        if (!names.length) return eventSound(ctx)?.sound_id
        const { items } = await discord(ctx).client.rest.request<{ items: Sound[] }>(
          "GET",
          `/guilds/${contextGuild(ctx, "$soundID", guild)}/soundboard-sounds`,
        )
        return items.find((s) => s.name === names.join(";"))?.sound_id
      },
    }),
  ],
})
