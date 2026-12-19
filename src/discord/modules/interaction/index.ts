import type { APIEmbed, APIMessage } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule, type Lazy, Signal, type Value } from "@/core"
import { parseDuration } from "@/core/stdlib/time"
import { Container } from "@/discord/container"
import { discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import {
  ack,
  build,
  type Comp,
  callback,
  canModal,
  type Interaction,
  interactionOf,
  type Option,
  repliable,
  send,
  serial,
  waitEvent,
  watchesComponent,
  watchesMessage,
  webhook,
} from "@/discord/interactions"
import { checkLength, LIMITS } from "@/discord/limits"
import { loaded, loadGuild, type Member, memberProps } from "@/discord/shared/member"
import { embedProps, messageProps } from "@/discord/shared/message-props"
import { list, plain } from "@/discord/views"

const is = (name: string, test: (i: Interaction) => boolean) =>
  defineFunction({
    name,
    run: (ctx) => {
      const i = interactionOf(ctx)
      return !!i && test(i)
    },
  })

const command = (type: number) => (i: Interaction) => i.type === 2 && i.data?.type === type
const component =
  (...types: number[]) =>
  (i: Interaction) =>
    i.type === 3 && types.includes(i.data?.component_type ?? -1)

const leafOptions = (options: Option[] = []): Option[] => {
  const first = options[0]
  return first && (first.type === 1 || first.type === 2) ? leafOptions(first.options) : options
}

const subcommand = (i: Interaction | undefined, group: boolean) => {
  const first = i?.data?.options?.[0]
  if (first?.type === 2) return group ? first.name : first.options?.[0]?.name
  return !group && first?.type === 1 ? first.name : undefined
}

const display = (options: Option[] = [], hide: boolean): string[] =>
  options.flatMap((o) =>
    o.value !== undefined ? [`${hide ? "" : `${o.name}: `}${o.value}`] : display(o.options, hide),
  )

const appCommand = async (ctx: Ctx, id?: string) => {
  const i = interactionOf(ctx)
  const { client } = discord(ctx)
  const target = id ?? i?.data?.id
  if (!target || (!id && i?.type !== 2 && i?.type !== 4)) return undefined
  const guild = !id && i?.data?.guild_id ? `/guilds/${i.data.guild_id}` : ""
  return client.rest
    .request<{ id: string; name: string; description: string; options?: unknown[] }>(
      "GET",
      `/applications/${client.user?.id}${guild}/commands/${target}`,
    )
    .catch(failed(undefined))
}

const reply = (name: string, flag: "followUp" | "update" | undefined, withId: boolean) =>
  defineFunction({
    name,
    brackets: false,
    args: withId ? [arg.string(), arg.bool().optional()] : [arg.string()],
    run: async (ctx, content, ret) => {
      const b = build(ctx)
      if (flag) b[flag] = true
      b.withResponse = ret === true
      discord(ctx).container.content = (content as string | undefined) ?? ""
      const message = await send(ctx)
      return ret ? message?.id : undefined
    },
  })

const findField = (comps: Comp[] = [], id: string): Comp | undefined => {
  for (const c of comps) {
    if (c.custom_id === id) return c
    const found = findField([...(c.components ?? []), ...(c.component ? [c.component] : [])], id)
    if (found) return found
  }
}

const withInteraction = async <T>(ctx: Ctx, i: unknown, fn: () => Promise<T>): Promise<T> => {
  const data = discord(ctx)
  const saved = [data.interaction, data.event, data.container] as const
  data.interaction = i
  data.event = i
  data.container = new Container()
  try {
    return await fn()
  } finally {
    ;[data.interaction, data.event, data.container] = saved
  }
}

const filterWith = (ctx: Ctx, filter: () => unknown) => (i: unknown) =>
  withInteraction(ctx, i, async () => (await filter()) === true)

const succeed = async (ctx: Ctx, i: unknown, code: Lazy) => {
  if (!i) return false
  const r = await withInteraction(ctx, i, async () => code())
  return r instanceof Signal ? r : true
}

const target = (i: Interaction | undefined) => (i?.data?.target_id ? i.data.target_id : undefined)

export default defineModule({
  name: "interaction",
  functions: [
    defineFunction({
      name: "$applicationCommandDescription",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, id) => (await appCommand(ctx, id))?.description,
    }),
    defineFunction({
      name: "$applicationCommandDisplay",
      brackets: false,
      args: [arg.bool()],
      run: (ctx, hide) => {
        const i = interactionOf(ctx)
        const d = i?.data
        if (i?.type !== 2 || !d) return null
        if (d.type !== 1) return `/${d.name}`
        const group = subcommand(i, true)
        const sub = subcommand(i, false)
        const path = group ? (sub ? ` ${group} ${sub}` : ` ${group}`) : sub ? ` ${sub}` : ""
        return `/${d.name}${path} ${display(d.options, hide ?? false).join(" ")}`
      },
    }),
    defineFunction({
      name: "$applicationCommandID",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, name) => {
        if (name === undefined) return interactionOf(ctx)?.type === 2 ? interactionOf(ctx)?.data?.id : undefined
        const { client } = discord(ctx)
        const list = await client.rest
          .request<{ id: string; name: string }[]>("GET", `/applications/${client.user?.id}/commands`)
          .catch(failed([]))
        return list.find((c) => c.name === name)?.id
      },
    }),
    defineFunction({
      name: "$applicationCommandName",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, id) => {
        const i = interactionOf(ctx)
        if (id === undefined) return i?.type === 2 || i?.type === 4 ? i.data?.name : undefined
        return (await appCommand(ctx, id))?.name
      },
    }),
    defineFunction({
      name: "$applicationCommandOptions",
      brackets: false,
      args: [arg.string()],
      run: async (ctx, id) => plain((await appCommand(ctx, id))?.options),
    }),
    defineFunction({
      name: "$applicationSubCommandGroupName",
      run: (ctx) => subcommand(interactionOf(ctx), true),
    }),
    defineFunction({
      name: "$applicationSubCommandName",
      run: (ctx) => subcommand(interactionOf(ctx), false),
    }),
    defineFunction({
      name: "$authorizingIntegrationOwners",
      brackets: false,
      args: [arg.enum(["Guild", "User"])],
      run: (ctx, type) => {
        const owners = interactionOf(ctx)?.authorizing_integration_owners
        return plain(owners && type ? owners[type === "Guild" ? "0" : "1"] : owners)
      },
    }),
    defineFunction({
      name: "$autocomplete",
      run: async (ctx) => {
        await send(ctx)
      },
    }),
    defineFunction({
      name: "$context",
      run: (ctx) => {
        const c = interactionOf(ctx)?.context
        return c === undefined ? undefined : ["Guild", "BotDM", "PrivateChannel"][c]
      },
    }),
    defineFunction({ name: "$customID", run: (ctx) => interactionOf(ctx)?.data?.custom_id }),
    defineFunction({
      name: "$defer",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        if (!i || !repliable(i)) return
        const ephemeral = discord(ctx).container.flags & 64
        await serial(i, async () => {
          if (ack(i).replied || ack(i).deferred) return
          await callback(discord(ctx).client, i, 5, ephemeral ? { flags: 64 } : undefined)
          Object.assign(ack(i), { deferred: true, thinking: true })
        })
      },
    }),
    defineFunction({
      name: "$deferUpdate",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        if (!i || (i.type !== 3 && i.type !== 5)) return
        await serial(i, async () => {
          if (ack(i).replied || ack(i).deferred) return
          await callback(discord(ctx).client, i, 6)
          ack(i).deferred = true
        })
      },
    }),
    defineFunction({
      name: "$ephemeral",
      run: (ctx) => {
        discord(ctx).container.flags |= 64
      },
    }),
    defineFunction({
      name: "$focusedOptionName",
      run: (ctx) => {
        const i = interactionOf(ctx)
        return i?.type === 4 ? leafOptions(i.data?.options).find((o) => o.focused)?.name : undefined
      },
    }),
    defineFunction({
      name: "$focusedOptionValue",
      run: (ctx) => {
        const i = interactionOf(ctx)
        return i?.type === 4 ? leafOptions(i.data?.options).find((o) => o.focused)?.value : undefined
      },
    }),
    defineFunction({
      name: "$input",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, id, sep) => {
        const i = interactionOf(ctx)
        if (i?.type !== 5) return
        const field = findField(i.data?.components, id)
        if (!field) return
        if (field.type === 28)
          return typeof field.value === "number" ? `#${field.value.toString(16).padStart(6, "0")}` : undefined
        if (field.value !== undefined) return field.value as Value
        const urls = i.data?.resolved?.attachments
        const values = (field.values ?? []).map((v) => (field.type === 19 ? (urls?.[v]?.url ?? v) : v))
        return list(values, sep)
      },
    }),
    defineFunction({
      name: "$interactionDelete",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        if (!i || !repliable(i)) return
        await serial(i, async () => {
          ack(i).thinking = false
          await discord(ctx)
            .client.rest.request("DELETE", `${webhook(i)}/messages/@original`)
            .catch(failed(undefined))
        })
      },
    }),
    reply("$interactionFollowUp", "followUp", true),
    defineFunction({ name: "$interactionRawData", run: (ctx) => plain(interactionOf(ctx)) }),
    reply("$interactionReply", undefined, true),
    defineFunction({
      name: "$interactionRequirePremium",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        if (i && repliable(i)) await callback(discord(ctx).client, i, 10)
      },
    }),
    reply("$interactionUpdate", "update", false),
    is("$isActivityCommand", command(4)),
    is("$isAnySelectMenu", component(3, 5, 6, 7, 8)),
    is("$isAutocomplete", (i) => i.type === 4),
    is("$isButton", component(2)),
    is("$isChannelSelectMenu", component(8)),
    is("$isCommand", command(1)),
    is("$isContextMenu", (i) => command(2)(i) || command(3)(i)),
    is("$isMentionableSelectMenu", component(7)),
    is("$isMenuItem", component(26)),
    is("$isMessageComponent", (i) => i.type === 3),
    is("$isMessageContextMenu", command(3)),
    is("$isModal", (i) => i.type === 5),
    is("$isRepliable", repliable),
    is("$isRoleSelectMenu", component(6)),
    is("$isSlashCommand", command(1)),
    is("$isStringSelectMenu", component(3)),
    is("$isUserContextMenu", command(2)),
    is("$isUserSelectMenu", component(5)),
    defineFunction({
      name: "$launchActivity",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        if (i && canModal(i) && !ack(i).replied && !ack(i).deferred) {
          await callback(discord(ctx).client, i, 12)
          ack(i).replied = true
        }
      },
    }),
    defineFunction({ name: "$locale", run: (ctx) => interactionOf(ctx)?.locale }),
    defineFunction({
      name: "$modal",
      args: [arg.string(), arg.string()],
      run: (ctx, id, title) => {
        checkLength("$modal", "the title", title, LIMITS.modalTitle)
        if (interactionOf(ctx)) build(ctx).modal = { custom_id: id, title, components: [] }
      },
    }),
    defineFunction({
      name: "$option",
      args: [arg.string()],
      run: (ctx, name) => {
        const i = interactionOf(ctx)
        const o = leafOptions(i?.data?.options).find((x) => x.name === name)
        if (o?.type === 11) return i?.data?.resolved?.attachments?.[String(o.value)]?.url
        return o?.value
      },
    }),
    defineFunction({
      name: "$selectMenuValues",
      brackets: false,
      args: [arg.number().optional(), arg.string().optional()],
      run: (ctx, index, sep) => {
        const i = interactionOf(ctx)
        if (!i || !component(3, 5, 6, 7, 8)(i)) return
        const values = i.data?.values ?? []
        return typeof index === "number" ? values[index] : list(values, sep)
      },
    }),
    defineFunction({
      name: "$showModal",
      run: async (ctx) => {
        const i = interactionOf(ctx)
        const modal = build(ctx).modal
        if (!i || !canModal(i) || !modal) return
        if (ack(i).replied || ack(i).deferred) {
          failed(undefined)(new DefeatError("$showModal: the interaction was already answered or deferred"))
          return
        }
        await callback(discord(ctx).client, i, 9, modal).catch(failed(undefined))
        ack(i).replied = true
        discord(ctx).container = new Container()
      },
    }),
    defineFunction({
      name: "$targetMember",
      args: [arg.enum(Object.keys(memberProps)), arg.string().optional()],
      run: async (ctx, prop, sep) => {
        const i = interactionOf(ctx)
        const id = target(i)
        const member = id && command(2)(i as Interaction) ? i?.data?.resolved?.members?.[id] : undefined
        if (!member || !i?.guild_id) return null
        const user = i.data?.resolved?.users?.[id as string]
        const guild = await loadGuild(ctx, "$targetMember", i.guild_id)
        const full = { ...member, user } as unknown as Member
        return (await memberProps[prop]?.(loaded(discord(ctx).client, guild, full), sep)) ?? null
      },
    }),
    defineFunction({
      name: "$targetMessage",
      args: [arg.enum(Object.keys(messageProps)), arg.string().optional()],
      run: (ctx, prop, sep) => {
        const i = interactionOf(ctx)
        const id = target(i)
        const message = id && command(3)(i as Interaction) ? i?.data?.resolved?.messages?.[id] : undefined
        if (!message) return null
        return messageProps[prop]?.({ ...message, guild_id: i?.guild_id }, sep, discord(ctx).client.user?.id) ?? null
      },
    }),
    defineFunction({
      name: "$targetMessageEmbeds",
      brackets: false,
      args: [arg.number().optional(), arg.enum(Object.keys(embedProps)).optional(), arg.number().optional()],
      run: (ctx, index, prop, field) => {
        const i = interactionOf(ctx)
        const id = target(i)
        const message: APIMessage | undefined =
          id && command(3)(i as Interaction) ? i?.data?.resolved?.messages?.[id] : undefined
        if (!message) return
        if (typeof index !== "number") return plain(message.embeds)
        const embed = message.embeds[index] as APIEmbed | undefined
        if (prop === undefined) return plain(embed)
        return embedProps[prop]?.(embed, field)
      },
    }),
    defineFunction({
      name: "$awaitComponent",
      args: [arg.string(), arg.string(), arg.lazyExpr(), arg.lazy(), arg.string()],
      run: async (ctx, _channel, message, filter, code, time) => {
        const i = await waitEvent<Interaction>(
          discord(ctx).client,
          "INTERACTION_CREATE",
          (x) => watchesComponent(discord(ctx).client, x, message) && filterWith(ctx, filter)(x),
          parseDuration(time),
        )
        return succeed(ctx, i, code)
      },
    }),
    defineFunction({
      name: "$awaitMessage",
      args: [arg.string(), arg.string(), arg.lazyExpr(), arg.string()],
      run: async (ctx, channel, variable, filter, time) => {
        const m = await waitEvent<APIMessage>(
          discord(ctx).client,
          "MESSAGE_CREATE",
          async (x) => {
            if (!watchesMessage(discord(ctx).client, x, channel)) return false
            ctx.scope.set(variable, x.id)
            return (await filter()) === true
          },
          parseDuration(time),
        )
        return m?.id
      },
    }),
    defineFunction({
      name: "$awaitModalSubmit",
      args: [arg.string(), arg.lazy(), arg.string()],
      run: async (ctx, id, code, time) => {
        const own = interactionOf(ctx)
        if (!own || !canModal(own)) return false
        const user = (own.member?.user ?? own.user)?.id
        const i = await waitEvent<Interaction>(
          discord(ctx).client,
          "INTERACTION_CREATE",
          (x) => x.type === 5 && x.data?.custom_id === id && (x.member?.user ?? x.user)?.id === user,
          parseDuration(time),
        )
        return succeed(ctx, i, code)
      },
    }),
  ],
})
