import type { APIMessage, APIUser } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { contextChannel, discord } from "@/discord/data"
import { emojiText, enumOf, ok, parseEmoji } from "@/discord/shared/channel"
import { paginate } from "@/discord/shared/paginate"
import { list } from "@/discord/views"

interface Vote {
  channel_id: string
  message_id: string
  answer_id: number
}

const vote = (ctx: Ctx, fn: string) => {
  const e = discord(ctx).event as Partial<Vote> | undefined
  if (e?.answer_id === undefined) throw new DefeatError(`${fn} can only be used in poll vote events`)
  return e as Vote
}

const answer = async (ctx: Ctx, fn: string) => {
  const v = vote(ctx, fn)
  const m = await discord(ctx).client.rest.request<APIMessage>(
    "GET",
    `/channels/${v.channel_id}/messages/${v.message_id}`,
  )
  return {
    media: m.poll?.answers.find((a) => a.answer_id === v.answer_id)?.poll_media,
    count: m.poll?.results?.answer_counts.find((a) => a.id === v.answer_id)?.count ?? 0,
  }
}

const answers = (ctx: Ctx, fn: string) => {
  const poll = discord(ctx).container.extra.poll as { answers: unknown[] } | undefined
  if (!poll) throw new DefeatError(`${fn} needs a poll, use $poll first`)
  return poll.answers
}

const media = (text: string, emoji: string | undefined) => {
  const e = parseEmoji(emoji)
  return { poll_media: { text, emoji: e ? (e.id ? { id: e.id } : { name: e.name }) : undefined } }
}

export default defineModule({
  name: "poll",
  functions: [
    defineFunction({
      name: "$poll",
      args: [arg.string(), arg.string(), arg.bool().optional(), arg.enum(enumOf("PollLayoutType")).optional()],
      run: (ctx, question, duration, multiselect, layout) => {
        discord(ctx).container.extra.poll = {
          question: { text: question },
          answers: [],
          duration: Math.max(1, Math.round(parseDuration(duration) / 3_600_000)),
          allow_multiselect: multiselect ?? false,
          layout_type: layout ? enumOf("PollLayoutType").indexOf(layout) + 1 : undefined,
        }
      },
    }),
    defineFunction({
      name: "$pollAnswer",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, text, emoji) => {
        answers(ctx, "$pollAnswer").push(media(text, emoji))
      },
    }),
    defineFunction({
      name: "$pollAnswers",
      args: [arg.string().rest()],
      run: (ctx, items) => {
        const list = answers(ctx, "$pollAnswers")
        for (let i = 0; i < items.length; i += 2) list.push(media(items[i] as string, items[i + 1]))
      },
    }),
    defineFunction({ name: "$pollAnswerID", run: (ctx) => vote(ctx, "$pollAnswerID").answer_id }),
    defineFunction({ name: "$pollAnswerMessageID", run: (ctx) => vote(ctx, "$pollAnswerMessageID").message_id }),
    defineFunction({
      name: "$pollAnswerText",
      run: async (ctx) => (await answer(ctx, "$pollAnswerText")).media?.text,
    }),
    defineFunction({
      name: "$pollAnswerEmoji",
      run: async (ctx) => {
        const e = (await answer(ctx, "$pollAnswerEmoji")).media?.emoji
        return e ? emojiText(e.id, e.name, e.animated) : undefined
      },
    }),
    defineFunction({
      name: "$pollAnswerVoteCount",
      run: async (ctx) => (await answer(ctx, "$pollAnswerVoteCount")).count,
    }),
    defineFunction({
      name: "$pollAnswerVoterIDs",
      brackets: false,
      args: [arg.string().optional()],
      run: async (ctx, sep) => {
        const v = vote(ctx, "$pollAnswerVoterIDs")
        const users = await paginate<APIUser>(
          discord(ctx).client.rest,
          `/channels/${v.channel_id}/polls/${v.message_id}/answers/${v.answer_id}`,
          100,
          (u) => u.id,
          (page) => (page as { users?: APIUser[] }).users ?? [],
        )
        return list(
          users.map((u) => u.id),
          sep,
        )
      },
    }),
    defineFunction({
      name: "$pollEnd",
      brackets: false,
      args: [arg.string(), arg.string()],
      run: (ctx, channel, message) => {
        const id = message || discord(ctx).message?.id
        if (!id) throw new DefeatError("$pollEnd needs a message ID")
        return ok(
          discord(ctx).client.rest.request(
            "POST",
            `/channels/${contextChannel(ctx, "$pollEnd", channel)}/polls/${id}/expire`,
          ),
        )
      },
    }),
  ],
})
