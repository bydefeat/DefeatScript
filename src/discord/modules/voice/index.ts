import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { contextGuild, discord } from "@/discord/data"
import { getVoice, joinVoice, leaveVoice, type VoiceConnection } from "@/discord/voice"

const guildArg = [arg.string().optional()] as const

const voice = (ctx: Ctx, fn: string, guild: string | undefined) => {
  const connection = getVoice(discord(ctx).client, contextGuild(ctx, fn, guild))
  if (!connection) throw new DefeatError(`${fn} needs the bot to be in a voice channel, use $joinVC first`)
  return connection
}

const source = (ctx: Ctx, fn: string, src: string) => {
  if (!/^https?:\/\//.test(src) && !discord(ctx).client.compileOptions.allowUnsafe)
    throw new DefeatError(`${fn} reads local files only with allowUnsafe, use an http(s) URL`)
  return src
}

const control = (name: string, act: (c: VoiceConnection) => unknown) =>
  defineFunction({
    name,
    brackets: false,
    args: guildArg,
    run: (ctx, guild) => {
      act(voice(ctx, name, guild))
    },
  })

const peek = (name: string, read: (c: VoiceConnection | undefined) => boolean | string[]) =>
  defineFunction({
    name,
    brackets: false,
    args: guildArg,
    run: (ctx, guild) => read(getVoice(discord(ctx).client, contextGuild(ctx, name, guild))),
  })

export default defineModule({
  name: "voice",
  functions: [
    defineFunction({
      name: "$joinVC",
      args: [arg.string(), arg.string().optional(), arg.bool().optional(), arg.bool().optional()],
      run: async (ctx, channel, guild, selfMute, selfDeaf) => {
        await joinVoice(discord(ctx).client, contextGuild(ctx, "$joinVC", guild), channel, selfMute, selfDeaf)
      },
    }),
    defineFunction({
      name: "$leaveVC",
      brackets: false,
      args: guildArg,
      run: (ctx, guild) => {
        leaveVoice(discord(ctx).client, contextGuild(ctx, "$leaveVC", guild))
      },
    }),
    defineFunction({
      name: "$playAudio",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, src, guild) => {
        const s = source(ctx, "$playAudio", src)
        return voice(ctx, "$playAudio", guild).play(s)
      },
    }),
    defineFunction({
      name: "$queueAudio",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, src, guild) => {
        const s = source(ctx, "$queueAudio", src)
        return voice(ctx, "$queueAudio", guild).enqueue(s)
      },
    }),
    control("$skipAudio", (c) => c.skip()),
    control("$stopAudio", (c) => c.stop()),
    control("$pauseAudio", (c) => c.pause()),
    control("$resumeAudio", (c) => c.resume()),
    peek("$isPlaying", (c) => c?.playing ?? false),
    peek("$voiceConnected", (c) => c?.ready ?? false),
    peek("$audioQueue", (c) => c?.queue.slice() ?? []),
    defineFunction({
      name: "$stageSpeak",
      args: [arg.bool().optional(), arg.string().optional()],
      run: async (ctx, speak, guild) => {
        await discord(ctx).client.rest.request(
          "PATCH",
          `/guilds/${contextGuild(ctx, "$stageSpeak", guild)}/voice-states/@me`,
          { suppress: speak === false },
        )
      },
    }),
  ],
})
