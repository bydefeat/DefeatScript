import type { APIMessage } from "discord-api-types/v10"
import {
  arg,
  type Ctx,
  DefeatError,
  defineFunction,
  defineModule,
  type Lazy,
  type LazyExpr,
  Resources,
  type Result,
  Signal,
  stringify,
} from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import type { DefeatClient } from "@/discord/client"
import { Container } from "@/discord/container"
import { type DiscordData, discord, outputChannel } from "@/discord/data"
import { ack, buildOf, callback, type Interaction, listen, send, serial } from "@/discord/interactions"
import { currentTenant, withTenant } from "@/discord/sandbox"

/** What $collectorID, $collectedCount and $collectorEndReason read, inside a collector's code */
interface CollectorInfo {
  id: string
  count: number
  reason?: string
}

const info = (ctx: Ctx) => (ctx.data as { collector?: CollectorInfo }).collector

const MAX_MS = 2 ** 31 - 1

const duration = (fn: string, time: string): number => {
  const ms = parseDuration(time)
  if (!(ms > 0)) throw new DefeatError(`${fn}: the time must be a positive duration, got "${time}"`)
  if (ms > MAX_MS) throw new DefeatError(`${fn}: "${time}" is longer than about 24.8 days`)
  return ms
}

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`

const room = (fn: string, ctx: Ctx) => {
  if (ctx.resources.collectors.size >= Resources.limits.collectors)
    throw new DefeatError(`${fn}: too many collectors running (limit ${Resources.limits.collectors}); stop some first`)
}

const userOf = (d: { member?: { user?: { id?: string } }; user?: { id?: string }; author?: { id?: string } }) =>
  d.member?.user?.id ?? d.user?.id ?? d.author?.id

/** Posts a script's output and what its container built to a channel, as a command's output is sent. */
const post = async (client: DefeatClient, channel: string | undefined, container: Container, output: Result) => {
  if (output !== null && !(output instanceof Signal)) {
    const text = stringify(output)
    if (text.trim()) container.content = text
  }
  const target = container.channel ?? channel
  const payload = container.payload()
  if (!target || !payload) return
  await client.rest.request<APIMessage>("POST", `/channels/${target}/messages`, payload, undefined, container.files)
}

/** Acknowledges a click nothing answered yet, so it never shows as failed. */
const settle = (client: DefeatClient, i: Interaction) =>
  serial(i, async () => {
    if (ack(i).replied || ack(i).deferred) return
    await callback(client, i, 6)
    ack(i).deferred = true
  })

/** Answers a component interaction with what the code built, or acknowledges it so the click never "fails". */
const answer = async (ctx: Ctx, i: Interaction, output: Result) => {
  const data = discord(ctx)
  if (output !== null && !(output instanceof Signal)) {
    const text = stringify(output)
    if (text.trim()) data.container.content = text
  }
  await send(ctx)
  await settle(data.client, i)
}

interface Kind<T> {
  fn: string
  event: string
  /** Whether an event is one this collector watches, before its filter */
  watches: (d: T) => boolean
  /** The run data its code sees for one event */
  data: (d: T) => Partial<DiscordData>
  /** Sends what the code built for one event */
  deliver: (ctx: Ctx, d: T, output: Result) => Promise<void>
  /** After the code failed for an event: what still has to be sent (a click's acknowledgement) */
  failed?: (ctx: Ctx, d: T) => Promise<void>
  /**
   * Whether events are handled at once rather than one after another: each click must be answered
   * within 3 seconds, so one slow click must not hold up the next
   */
  concurrent?: boolean
}

interface Options {
  filter?: LazyExpr
  code: Lazy
  time: string
  max?: number
  end?: Lazy
}

/**
 * Runs `code` for every matching event until the time is up or `max` events were collected, then `end`
 * once. The code runs detached, like a timer: on the variables where the collector was made, each event
 * with its own step budget, as the same guild under sandbox. destroy() stops it without its end code.
 */
const collect = <T>(ctx: Ctx, kind: Kind<T>, o: Options, endChannel?: string): string => {
  room(kind.fn, ctx)
  const ms = duration(kind.fn, o.time)
  if (o.max !== undefined && !(Number.isInteger(o.max) && o.max > 0))
    throw new DefeatError(`${kind.fn}: max must be a positive whole number, got ${o.max}`)
  const { client } = discord(ctx)
  const resources = ctx.resources
  const tenant = currentTenant()
  const scope = ctx.scope
  const state: CollectorInfo = { id: newId("col"), count: 0 }
  const runData = (extra: Partial<DiscordData>) =>
    ({ ...ctx.data, container: new Container(), collector: state, ...extra }) as Record<string, unknown>
  const confined = <R>(fn: () => R): R => (tenant ? withTenant(tenant, fn) : fn())

  let finished = false
  const finish = (reason?: string) => {
    if (finished) return
    finished = true
    stopListening()
    clearTimeout(timer)
    resources.all.delete(timer)
    resources.collectors.delete(state.id)
    // no reason: the owner is going away (destroy), and nothing more of the script may run
    if (!reason || !o.end) return
    state.reason = reason
    const end = o.end
    const forked = ctx.fork({ scope, data: runData({}) })
    void confined(() =>
      Promise.resolve()
        .then(() => end(forked))
        .then((out) => post(client, endChannel, discord(forked).container, out)),
    ).catch((e) => ctx.onError?.(e))
  }

  const handle = async (d: T) => {
    const forked = ctx.fork({ scope, data: runData(kind.data(d)) })
    try {
      if (o.filter && (await o.filter(forked)) !== true) return
      // the limit may have been reached by another event while this one's filter ran
      if (finished || (o.max !== undefined && state.count >= o.max)) return
      state.count++
      const last = o.max !== undefined && state.count >= o.max
      // the limit is reached: no event after this one is taken, even while this one still runs
      if (last) stopListening()
      try {
        let output: Result
        try {
          output = await o.code(forked)
        } catch (e) {
          await kind.failed?.(forked, d).catch(() => {})
          throw e
        }
        await kind.deliver(forked, d, output)
      } finally {
        if (last) finish("limit")
      }
    } catch (e) {
      ctx.onError?.(e)
    }
  }
  const stopListening = listen<T>(client, kind.event, (d) => {
    if (d === undefined) return finish()
    if (finished || !kind.watches(d)) return
    const work = handle(d)
    return kind.concurrent ? undefined : work
  })
  const timer = setTimeout(() => finish("time"), ms)
  resources.all.add(timer)
  resources.collectors.set(state.id, finish)
  return state.id
}

const NAV = ["first", "prev", "next", "last"] as const

/** The paginator's row: first, previous, the page number, next, last. */
const navRow = (token: string, page: number, pages: number, disabled = false) => {
  const button = (id: string, label: string, off: boolean) => ({
    type: 2,
    style: 2,
    custom_id: `dspage:${token}:${id}`,
    label,
    disabled: disabled || off,
  })
  return {
    type: 1,
    components: [
      button("first", "⏮", page === 0),
      button("prev", "◀", page === 0),
      button("page", `${page + 1}/${pages}`, true),
      button("next", "▶", page === pages - 1),
      button("last", "⏭", page === pages - 1),
    ],
  }
}

export default defineModule({
  name: "collector",
  functions: [
    defineFunction({
      name: "$createComponentCollector",
      args: [
        arg.string(),
        arg.lazyExpr().optional(),
        arg.lazy(),
        arg.string(),
        arg.number().optional(),
        arg.lazy().optional(),
      ],
      run: (ctx, message, filter, code, time, max, end) => {
        const { client } = discord(ctx)
        const channel = (() => {
          try {
            return outputChannel(ctx, "$createComponentCollector")
          } catch {
            return undefined
          }
        })()
        return collect<Interaction>(
          ctx,
          {
            fn: "$createComponentCollector",
            event: "INTERACTION_CREATE",
            watches: (i) =>
              i.type === 3 && i.message?.id === message && client.allowed(userOf(i), i.guild_id ?? undefined),
            data: (i) => ({ interaction: i, event: i, channel: i.channel_id }),
            deliver: (forked, i, out) => answer(forked, i, out),
            failed: (_, i) => settle(client, i),
            concurrent: true,
          },
          { filter, code, time, max, end },
          channel,
        )
      },
    }),
    defineFunction({
      name: "$createMessageCollector",
      args: [
        arg.string(),
        arg.lazyExpr().optional(),
        arg.lazy(),
        arg.string(),
        arg.number().optional(),
        arg.lazy().optional(),
      ],
      run: (ctx, channel, filter, code, time, max, end) => {
        const { client } = discord(ctx)
        return collect<APIMessage & { guild_id?: string }>(
          ctx,
          {
            fn: "$createMessageCollector",
            event: "MESSAGE_CREATE",
            // never its own messages: what the code sends must not be collected again
            watches: (m) =>
              m.channel_id === channel &&
              m.author?.id !== client.user?.id &&
              client.allowed(m.author?.id, m.guild_id ?? undefined),
            data: (m) => ({
              message: m,
              event: m,
              channel: m.channel_id,
              args: (m.content ?? "").split(/ +/).filter(Boolean),
            }),
            deliver: (forked, m, out) => post(client, m.channel_id, discord(forked).container, out),
          },
          { filter, code, time, max, end },
          channel,
        )
      },
    }),
    defineFunction({
      name: "$stopCollector",
      args: [arg.string()],
      run: (ctx, id) => {
        const stop = ctx.resources.collectors.get(id)
        stop?.("stopped")
        return stop !== undefined
      },
    }),
    defineFunction({ name: "$collectorID", run: (ctx) => info(ctx)?.id }),
    defineFunction({ name: "$collectedCount", run: (ctx) => info(ctx)?.count ?? 0 }),
    defineFunction({ name: "$collectorEndReason", run: (ctx) => info(ctx)?.reason }),
    defineFunction({
      name: "$paginate",
      args: [arg.string(), arg.lazy().rest()],
      run: async (ctx, time, pages) => {
        if (!pages.length) throw new DefeatError("$paginate needs at least one page")
        const ms = duration("$paginate", time)
        // checked before anything is sent: a full paginator would otherwise leave buttons nobody answers
        if (pages.length > 1) room("$paginate", ctx)
        const data = discord(ctx)
        const { client } = data
        const own = data.interaction as Interaction | undefined
        // only whoever ran the command turns the pages; without one (an event), anyone may
        const owner = own ? userOf(own) : data.message?.author?.id
        const token = crypto.randomUUID().replaceAll("-", "").slice(0, 20)
        const tenant = currentTenant()
        const confined = <R>(fn: () => R): R => (tenant ? withTenant(tenant, fn) : fn())
        const scope = ctx.scope
        const startedAt = Date.now()
        let shown: unknown[] = []

        /** One page, built by its code on a fresh container, with the paginator's row added */
        const render = async (page: number, extra: Partial<DiscordData>) => {
          const container = new Container()
          const forked = ctx.fork({ scope, data: { ...ctx.data, container, ...extra } as Record<string, unknown> })
          const out = await (pages[page] as Lazy)(forked)
          const built = discord(forked).container
          if (out !== null && !(out instanceof Signal)) {
            const text = stringify(out)
            if (text.trim()) built.content = text
          }
          if (pages.length > 1) built.components.push(navRow(token, page, pages.length))
          shown = built.components
          return built
        }

        const first = await render(0, {})
        // $ephemeral before $paginate: the reply is still the command's own, and stays private
        if (own) first.flags |= data.container.flags & 64
        let sent: APIMessage | undefined
        if (own) {
          buildOf(first).withResponse = true
          const container = data.container
          data.container = first
          try {
            sent = await send(ctx)
          } finally {
            data.container = container
          }
        } else {
          const channel = outputChannel(ctx, "$paginate")
          const payload = first.payload()
          if (payload)
            sent = await client.rest.request<APIMessage>(
              "POST",
              `/channels/${channel}/messages`,
              payload,
              undefined,
              first.files,
            )
        }
        // the client was destroyed while the first page was sent: nothing may be left running
        if (pages.length === 1 || ctx.cancelled) return

        const resources = ctx.resources
        let page = 0
        let last: { i: Interaction; at: number } | undefined
        const id = newId("page")
        let finished = false
        /** The click being handled: the buttons go grey only once it has been answered */
        let busy: Promise<unknown> = Promise.resolve()
        const finish = (disable = true) => {
          if (finished) return
          finished = true
          stop()
          clearTimeout(timer)
          resources.all.delete(timer)
          resources.collectors.delete(id)
          if (!disable) return
          const grey = () => {
            const components = shown.map((row, n) =>
              n === shown.length - 1 ? navRow(token, page, pages.length, true) : row,
            )
            // through the last click's token while it is fresh, else the command's own (an ephemeral
            // reply can only be edited that way), else as the bot
            const TOKEN_LIFE = 14 * 60_000
            const through = last && Date.now() - last.at < TOKEN_LIFE ? last.i : undefined
            const fresh = through ?? (own && Date.now() - startedAt < TOKEN_LIFE ? own : undefined)
            if (fresh)
              return client.rest.request(
                "PATCH",
                `/webhooks/${fresh.application_id}/${fresh.token}/messages/@original`,
                { components },
              )
            if (sent)
              return client.rest.request("PATCH", `/channels/${sent.channel_id}/messages/${sent.id}`, { components })
          }
          void busy.then(() => confined(grey)).catch(() => {})
        }
        const turn = async (i: Interaction, custom: string) => {
          try {
            if (owner && userOf(i) !== owner) {
              await serial(i, async () => {
                if (ack(i).replied || ack(i).deferred) return
                await callback(client, i, 4, { content: `Only <@${owner}> can turn these pages.`, flags: 64 })
                ack(i).replied = true
              })
              return
            }
            const move = custom.slice(`dspage:${token}:`.length) as (typeof NAV)[number]
            page =
              move === "first"
                ? 0
                : move === "prev"
                  ? Math.max(0, page - 1)
                  : move === "next"
                    ? Math.min(pages.length - 1, page + 1)
                    : move === "last"
                      ? pages.length - 1
                      : page
            last = { i, at: Date.now() }
            const built = await render(page, { interaction: i, event: i, channel: i.channel_id })
            const payload = built.payload() ?? { content: "", components: built.components }
            await serial(i, async () => {
              // something else (an interactionCreate command) answered the click first: its token's
              // message may be that answer, so the page is edited as the bot
              if (ack(i).replied || ack(i).deferred) {
                if (sent)
                  await client.rest.request(
                    "PATCH",
                    `/channels/${sent.channel_id}/messages/${sent.id}`,
                    payload,
                    undefined,
                    built.files,
                  )
                return
              }
              await callback(client, i, 7, payload, built)
              ack(i).replied = true
            })
          } catch (e) {
            ctx.onError?.(e)
          }
        }
        const stop = listen<Interaction>(client, "INTERACTION_CREATE", (i) => {
          if (i === undefined) return finish(false)
          const custom = i.data?.custom_id ?? ""
          if (finished || i.type !== 3 || !custom.startsWith(`dspage:${token}:`)) return
          if (!client.allowed(userOf(i), i.guild_id ?? undefined)) return
          busy = turn(i, custom)
          return busy
        })
        const timer = setTimeout(() => finish(), ms)
        resources.all.add(timer)
        resources.collectors.set(id, (reason) => finish(reason !== undefined))
      },
    }),
  ],
})
