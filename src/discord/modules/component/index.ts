import type { APIMessage } from "discord-api-types/v10"
import {
  arg,
  type Ctx,
  DefeatError,
  defineFunction,
  defineModule,
  type Lazy,
  type MaybePromise,
  type Result,
  Signal,
  then,
} from "@/core"
import { Container } from "@/discord/container"
import { contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { build, type Comp, interactionOf } from "@/discord/interactions"
import { checkLength, checkMessage, LIMITS } from "@/discord/limits"
import { parseColor } from "@/discord/views"

const V2 = 1 << 15
const STYLES = ["Primary", "Secondary", "Success", "Danger", "Link", "Premium"]
const CHANNEL_TYPES: Record<string, number> = {
  GuildText: 0,
  DM: 1,
  GuildVoice: 2,
  GroupDM: 3,
  GuildCategory: 4,
  GuildAnnouncement: 5,
  AnnouncementThread: 10,
  PublicThread: 11,
  PrivateThread: 12,
  GuildStageVoice: 13,
  GuildDirectory: 14,
  GuildForum: 15,
  GuildMedia: 16,
  GuildNews: 5,
  GuildNewsThread: 10,
  GuildPublicThread: 11,
  GuildPrivateThread: 12,
}
const SELECTS = { string: 3, user: 5, role: 6, mentionable: 7, channel: 8 } as const

const emoji = (text: string) => {
  const m = text.match(/^<(a?):(\w+):(\d+)>$/)
  if (m) return { animated: m[1] === "a", name: m[2], id: m[3] }
  return /^\d{16,20}$/.test(text) ? { id: text } : { name: text }
}

const button = (id: string, label: string, style: string, emo?: string, disabled?: boolean): Comp => {
  const s = STYLES.indexOf(style) + 1
  const btn: Comp = { type: 2, style: s, disabled: disabled ?? false }
  if (s === 5) btn.url = id
  else if (s === 6) btn.sku_id = id
  else btn.custom_id = id
  if (s !== 6) {
    if (label) btn.label = label
    if (emo) btn.emoji = emoji(emo)
  }
  return btn
}

const editButton = (btn: Comp, id: string, label?: string, style?: string, emo?: string, disabled?: boolean) => {
  const s = style ? STYLES.indexOf(style) + 1 : (btn.style as number)
  if (label) btn.label = label
  btn.style = s
  if (emo) btn.emoji = emoji(emo)
  if (disabled !== undefined) btn.disabled = disabled
  delete btn.url
  delete btn.sku_id
  delete btn.custom_id
  if (s === 5) btn.url = id
  else if (s === 6) {
    btn.sku_id = id
    delete btn.label
    delete btn.emoji
  } else btn.custom_id = id
}

const menu = (
  type: number,
  id: string,
  placeholder?: string,
  min?: number,
  max?: number,
  disabled?: boolean,
  required?: boolean,
): Comp => {
  const m: Comp = { type, custom_id: id, disabled: disabled ?? false }
  if (type === 3) m.options = []
  if (required !== undefined) m.required = required
  if (placeholder) m.placeholder = placeholder
  if (min !== undefined) m.min_values = min
  if (max !== undefined) m.max_values = max
  return m
}

function* walk(comps: Comp[]): Generator<Comp> {
  for (const c of comps) {
    yield c
    if (c.components) yield* walk(c.components)
    if (c.component) yield* walk([c.component])
    if (c.accessory) yield* walk([c.accessory])
    for (const sub of [c.items, c.groups]) if (Array.isArray(sub)) yield* walk(sub as Comp[])
  }
}

const lastComponent = (ctx: Ctx) => {
  const b = build(ctx)
  return b.label?.component ?? b.row?.components?.[0]
}

const v2 = (ctx: Ctx): Comp[] => {
  const container = discord(ctx).container
  const b = build(ctx)
  container.flags |= V2
  b.row = undefined
  return b.box?.components ?? (container.components as Comp[])
}

const nested = (code: Lazy, after: () => void): MaybePromise<Result | undefined> =>
  then(code(), (r) => {
    after()
    return r instanceof Signal ? r : undefined
  })

const toRow = (ctx: Ctx, comp: Comp) => {
  const b = build(ctx)
  if (b.label) {
    if (!comp.disabled) delete comp.disabled
    b.label.component = comp
  } else b.row?.components?.push(comp)
}

const V2_TYPES = [9, 10, 12, 13, 14, 17, 24, 25]

const fetchMessage = (ctx: Ctx, channel: string, id: string) =>
  discord(ctx).client.rest.request<APIMessage>("GET", `/channels/${channel}/messages/${id}`)

const compsOf = (message: APIMessage) => (message.components ?? []) as unknown as Comp[]

const saveComps = async (
  ctx: Ctx,
  fn: string | undefined,
  channel: string,
  id: string,
  message: APIMessage,
  components: Comp[],
) => {
  const flags = message.flags ?? 0
  const isV2 = (flags & V2) !== 0 || [...walk(components)].some((c) => V2_TYPES.includes(c.type))
  const body: { components: Comp[]; flags?: number } = { components }
  if (isV2) body.flags = (flags & 4) | V2
  if (fn) checkMessage(body, fn)
  return discord(ctx)
    .client.rest.request("PATCH", `/channels/${channel}/messages/${id}`, body)
    .then(() => true)
    .catch(failed(false))
}

const editMessage =
  (fn?: string) => async (ctx: Ctx, channel: string, id: string, change: (comps: Comp[]) => MaybePromise<unknown>) => {
    const message = await fetchMessage(ctx, channel, id)
    const comps = compsOf(message)
    await change(comps)
    return saveComps(ctx, fn, channel, id, message, comps)
  }

const defaults = (ids: string[], type: string) => ids.filter(Boolean).map((id) => ({ id, type }))

const mentionDefaults = async (ctx: Ctx, ids: string[]) => {
  const { client } = discord(ctx)
  const guild = contextGuild(ctx, "$addMentionableSelectMenu")
  const roles =
    client.cache.guilds.get(guild)?.roles ??
    (await client.rest.request<{ id: string }[]>("GET", `/guilds/${guild}/roles`))
  return ids.filter(Boolean).map((id) => ({ id, type: roles.some((r) => r.id === id) ? "role" : "user" }))
}

const INTERACTIVE = [2, 3, 5, 6, 7, 8, 26]

const setDisabled = (list: (Comp | undefined)[], disabled: boolean, onlyButtons: boolean) => {
  for (const c of walk(list.filter((x) => x !== undefined)))
    if (onlyButtons ? c.type === 2 : INTERACTIVE.includes(c.type)) c.disabled = disabled
}

const findButton = (comps: Comp[], id: string) => [...walk(comps)].find((c) => c.type === 2 && c.custom_id === id)

const removeById = (comps: Comp[], id: string): { parent: Comp; emptied: boolean } | undefined => {
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i] as Comp
    const list = c.components
    if (list) {
      const n = list.findIndex((x) => x.custom_id === id)
      if (n !== -1) {
        list.splice(n, 1)
        const emptied = c.type === 1 && list.length === 0
        if (emptied) comps.splice(i, 1)
        return { parent: c, emptied }
      }
    }
    for (const sub of [list, c.items, c.groups]) {
      const inner = Array.isArray(sub) ? removeById(sub as Comp[], id) : undefined
      if (inner) return inner
    }
  }
  return undefined
}

type MenuEdit = [string?, boolean?, number?, number?]

const applyMenu = (m: Comp, id: string, [placeholder, disabled, min, max]: MenuEdit, values?: unknown[]) => {
  m.custom_id = id
  if (placeholder) m.placeholder = placeholder
  if (disabled !== undefined) m.disabled = disabled
  if (min !== undefined) m.min_values = min
  if (max !== undefined) m.max_values = max
  if (values?.length) m.default_values = values
}

const findMenu = (comps: Comp[], type: number, id: string) =>
  [...walk(comps)].find((c) => c.type === type && c.custom_id === id)

const selectFunctions = (kind: keyof typeof SELECTS, title: string, defaultType?: "channel" | "role" | "user") => {
  const type = SELECTS[kind]
  const resolveDefaults = (ctx: Ctx, ids: string[]) =>
    kind === "mentionable" ? mentionDefaults(ctx, ids) : defaults(ids, defaultType ?? "user")
  const add =
    kind === "string"
      ? defineFunction({
          name: "$addStringSelectMenu",
          args: [
            arg.string(),
            arg.string().optional(),
            arg.bool().optional(),
            arg.number().optional(),
            arg.number().optional(),
            arg.bool().optional(),
          ],
          run: (ctx, id, placeholder, disabled, min, max, required) => {
            toRow(ctx, menu(type, id, placeholder, min, max, disabled, required))
          },
        })
      : defineFunction({
          name: `$add${title}SelectMenu`,
          args: [
            arg.string(),
            arg.string().optional(),
            arg.number().optional(),
            arg.number().optional(),
            arg.bool().optional(),
            arg.bool().optional(),
          ],
          run: (ctx, id, placeholder, min, max, disabled, required) => {
            toRow(ctx, menu(type, id, placeholder, min, max, disabled, required))
          },
        })
  const addTo =
    kind === "string"
      ? defineFunction({
          name: "$addStringSelectMenuTo",
          args: [
            arg.string(),
            arg.string(),
            arg.string(),
            arg.string().optional(),
            arg.bool().optional(),
            arg.number().optional(),
            arg.number().optional(),
          ],
          run: (ctx, channel, message, id, placeholder, disabled, min, max) =>
            editMessage("$addStringSelectMenuTo")(ctx, channel, message, (comps) => {
              comps.push({ type: 1, components: [menu(type, id, placeholder, min, max, disabled)] })
            }),
        })
      : defineFunction({
          name: `$add${title}SelectMenuTo`,
          args: [
            arg.string(),
            arg.string(),
            arg.string(),
            arg.string().optional(),
            arg.number().optional(),
            arg.number().optional(),
            arg.bool().optional(),
            arg.string().optional().rest(),
          ],
          run: (ctx, channel, message, id, placeholder, min, max, disabled, ids) =>
            editMessage(`$add${title}SelectMenuTo`)(ctx, channel, message, async (comps) => {
              const m = menu(type, id, placeholder, min, max, disabled)
              if (ids.length) m.default_values = await resolveDefaults(ctx, ids)
              comps.push({ type: 1, components: [m] })
            }),
        })
  const editArgs = [
    arg.string(),
    arg.string(),
    arg.string().optional(),
    arg.bool().optional(),
    arg.number().optional(),
    arg.number().optional(),
  ] as const
  const edit =
    kind === "string"
      ? defineFunction({
          name: "$editStringSelectMenu",
          args: editArgs,
          run: (ctx, old, id, ...rest) => {
            const m = findMenu(discord(ctx).container.components as Comp[], type, old)
            if (m) applyMenu(m, id, rest)
          },
        })
      : defineFunction({
          name: `$edit${title}SelectMenu`,
          args: [...editArgs, arg.string().optional().rest()],
          run: async (ctx, old, id, placeholder, disabled, min, max, ids) => {
            const m = findMenu(discord(ctx).container.components as Comp[], type, old)
            if (m)
              applyMenu(m, id, [placeholder, disabled, min, max], ids.length ? await resolveDefaults(ctx, ids) : [])
          },
        })
  const editOf =
    kind === "string"
      ? defineFunction({
          name: "$editStringSelectMenuOf",
          args: [arg.string(), arg.string(), ...editArgs],
          run: (ctx, channel, message, old, id, ...rest) =>
            editMessage("$editStringSelectMenuOf")(ctx, channel, message, (comps) => {
              const m = findMenu(comps, type, old)
              if (m) applyMenu(m, id, rest)
            }),
        })
      : defineFunction({
          name: `$edit${title}SelectMenuOf`,
          args: [arg.string(), arg.string(), ...editArgs, arg.string().optional().rest()],
          run: (ctx, channel, message, old, id, placeholder, disabled, min, max, ids) =>
            editMessage(`$edit${title}SelectMenuOf`)(ctx, channel, message, async (comps) => {
              const m = findMenu(comps, type, old)
              if (m)
                applyMenu(m, id, [placeholder, disabled, min, max], ids.length ? await resolveDefaults(ctx, ids) : [])
            }),
        })
  return [add, addTo, edit, editOf]
}

const buttonArgs = [
  arg.string(),
  arg.string(),
  arg.enum(STYLES),
  arg.string().optional(),
  arg.bool().optional(),
] as const

const editButtonArgs = [
  arg.string(),
  arg.string(),
  arg.string().optional(),
  arg.enum(STYLES).optional(),
  arg.string().optional(),
  arg.bool().optional(),
] as const

const msgArgs = [arg.string(), arg.string()] as const

const option = (label: string, value: string, description?: string, def?: boolean) => {
  const o: Record<string, unknown> = { label, value, default: def ?? false }
  if (description) o.description = description
  return o
}

const toggles = (word: "disable" | "enable") => {
  const off = word === "disable"
  return [
    defineFunction({
      name: `$${word}Buttons`,
      brackets: false,
      args: [arg.number()],
      run: (ctx, index) => {
        const comps = discord(ctx).container.components as Comp[]
        setDisabled(index === undefined ? comps : [comps[index]], off, true)
      },
    }),
    defineFunction({
      name: `$${word}ButtonsOf`,
      args: [...msgArgs, arg.number().optional()],
      run: (ctx, channel, message, index) =>
        editMessage()(ctx, channel, message, (comps) =>
          setDisabled(index === undefined ? comps : [comps[index]], off, true),
        ),
    }),
    defineFunction({
      name: `$${word}Components`,
      run: (ctx) => {
        setDisabled(discord(ctx).container.components as Comp[], off, false)
      },
    }),
    defineFunction({
      name: `$${word}ComponentsOf`,
      args: msgArgs,
      run: (ctx, channel, message) => editMessage()(ctx, channel, message, (comps) => setDisabled(comps, off, false)),
    }),
  ]
}

const labelled = (ctx: Ctx, comp: Comp) => {
  const label = build(ctx).label
  if (label) label.component = comp
}

const lastOf = (ctx: Ctx, type: number) => {
  const c = lastComponent(ctx)
  return c?.type === type ? c : undefined
}

const addDefaults = (name: string, types: number[], type: string) =>
  defineFunction({
    name,
    args: [arg.string().rest()],
    run: (ctx, ids) => {
      const m = lastComponent(ctx)
      if (m && types.includes(m.type))
        m.default_values = [...((m.default_values as unknown[]) ?? []), ...defaults(ids, type)]
    },
  })

const groupOption = (name: string, type: number) =>
  defineFunction({
    name,
    args: [arg.string(), arg.string(), arg.string().optional(), arg.bool().optional()],
    run: (ctx, label, value, description, def) => {
      lastOf(ctx, type)?.options?.push(option(label, value, description, def))
    },
  })

const channelTypes = (name: string, replace: boolean) =>
  defineFunction({
    name,
    args: [arg.enum(Object.keys(CHANNEL_TYPES)).rest()],
    run: (ctx, types) => {
      const m = lastOf(ctx, 8)
      if (!m) return
      const values = types.map((t) => CHANNEL_TYPES[t] as number)
      m.channel_types = replace ? values : [...((m.channel_types as number[]) ?? []), ...values]
    },
  })

const media = (url: string, description?: string, spoiler?: boolean) => {
  const item: Comp = { type: 11, media: { url }, spoiler: spoiler ?? false }
  if (description) item.description = description
  return item
}

const THUMBNAIL_SIZES = ["LargeResponsive", "Large", "MediumResponsive", "Medium", "Small"]
const MENU_STYLES = ["Default", "Danger", "Link"]

export default defineModule({
  name: "component",
  functions: [
    defineFunction({
      name: "$addActionRow",
      run: (ctx) => {
        const b = build(ctx)
        const row: Comp = { type: 1, components: [] }
        ;(b.box?.components ?? (discord(ctx).container.components as Comp[])).push(row)
        b.row = row
      },
    }),
    defineFunction({
      name: "$addActionRowTo",
      args: [...msgArgs, arg.lazy(), arg.bool().optional()],
      run: async (ctx, channel, message, code, keep) => {
        const msg = await fetchMessage(ctx, channel, message)
        const comps = compsOf(msg)
        const data = discord(ctx)
        const previous = data.container
        const container = new Container()
        container.components = keep ? comps : []
        data.container = container
        try {
          const r = await code()
          if (r instanceof Signal) return r
        } finally {
          data.container = previous
        }
        return saveComps(ctx, "$addActionRowTo", channel, message, msg, container.components as Comp[])
      },
    }),
    defineFunction({
      name: "$addButton",
      args: buttonArgs,
      run: (ctx, id, label, style, emo, disabled) => {
        const b = build(ctx)
        const btn = button(id, label, style, emo, disabled)
        if (b.section) b.section.accessory = btn
        else b.row?.components?.push(btn)
      },
    }),
    defineFunction({
      name: "$addButtonTo",
      args: [...msgArgs, ...buttonArgs],
      run: (ctx, channel, message, id, label, style, emo, disabled) =>
        editMessage("$addButtonTo")(ctx, channel, message, (comps) => {
          const btn = button(id, label, style, emo, disabled)
          const last = comps.at(-1)
          const fits =
            last?.type === 1 && (last.components ?? []).length < 5 && last.components?.every((c) => c.type === 2)
          if (fits) last.components?.push(btn)
          else comps.push({ type: 1, components: [btn] })
        }),
    }),
    ...selectFunctions("string", "String"),
    ...selectFunctions("user", "User", "user"),
    ...selectFunctions("role", "Role", "role"),
    ...selectFunctions("channel", "Channel", "channel"),
    ...selectFunctions("mentionable", "Mentionable"),
    channelTypes("$addChannelType", false),
    channelTypes("$setChannelType", true),
    addDefaults("$addDefaultChannelOption", [8], "channel"),
    addDefaults("$addDefaultRoleOption", [6, 7], "role"),
    addDefaults("$addDefaultUserOption", [5, 7], "user"),
    defineFunction({
      name: "$addCheckbox",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, id, def) => {
        labelled(ctx, def === undefined ? { type: 23, custom_id: id } : { type: 23, custom_id: id, default: def })
      },
    }),
    defineFunction({
      name: "$addCheckboxGroup",
      args: [arg.string(), arg.number().optional(), arg.number().optional(), arg.bool().optional()],
      run: (ctx, id, min, max, required) => {
        const c: Comp = { type: 22, custom_id: id, required: required ?? false, options: [] }
        if (min !== undefined) c.min_values = min
        if (max !== undefined) c.max_values = max
        labelled(ctx, c)
      },
    }),
    groupOption("$addCheckboxOption", 22),
    defineFunction({
      name: "$addCollapsible",
      args: [arg.lazy()],
      run: (ctx, code) => {
        const target = v2(ctx)
        const b = build(ctx)
        const collapsible: Comp = { type: 24, items: [] }
        target.push(collapsible)
        const previous = b.collapsible
        b.collapsible = collapsible
        return nested(code, () => {
          b.collapsible = previous
          b.row = undefined
        })
      },
    }),
    defineFunction({
      name: "$addCollapsibleItem",
      args: [arg.string(), arg.string().optional(), arg.bool().optional(), arg.lazy()],
      run: (ctx, label, description, expanded, code) => {
        const b = build(ctx)
        if (!b.collapsible) throw new DefeatError("$addCollapsibleItem: use it inside $addCollapsible")
        const item: Record<string, unknown> = { label, components: [] }
        if (description) item.description = description
        if (expanded) item.expanded = true
        ;(b.collapsible.items as unknown[]).push(item)
        const previous = b.box
        b.box = item as Comp
        b.row = undefined
        return nested(code, () => {
          b.box = previous
          b.row = undefined
        })
      },
    }),
    defineFunction({
      name: "$addColorPicker",
      args: [arg.string(), arg.bool().optional(), arg.string().optional()],
      run: (ctx, id, required, def) => {
        const c: Comp = { type: 28, custom_id: id, required: required ?? false }
        if (def) {
          const color = parseColor(def)
          if (color === undefined) throw new DefeatError(`Invalid color "${def}", use a hex color like #5865F2`)
          c.default = color
        }
        labelled(ctx, c)
      },
    }),
    defineFunction({
      name: "$addRadioGroup",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, id, required) => {
        labelled(ctx, { type: 21, custom_id: id, required: required ?? false, options: [] })
      },
    }),
    groupOption("$addRadioOption", 21),
    defineFunction({
      name: "$addOverflowMenu",
      run: (ctx) => {
        const b = build(ctx)
        const menu: Comp = { type: 25, groups: [] }
        if (b.section) b.section.accessory = menu
        else if (b.row) b.row.components?.push(menu)
        else return
        discord(ctx).container.flags |= V2
        b.menu = menu
      },
    }),
    defineFunction({
      name: "$addMenuGroup",
      brackets: false,
      args: [arg.string().optional()],
      run: (ctx, label) => {
        const group: Record<string, unknown> = { components: [] }
        if (label) group.label = label
        ;(build(ctx).menu?.groups as unknown[] | undefined)?.push(group)
      },
    }),
    defineFunction({
      name: "$addMenuItem",
      args: [
        arg.string(),
        arg.string(),
        arg.enum(MENU_STYLES).optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
      ],
      run: (ctx, id, label, style, description, emo, disabled) => {
        const groups = build(ctx).menu?.groups as { components: Comp[] }[] | undefined
        if (!groups) return
        if (!groups.length) groups.push({ components: [] })
        const s = style ? MENU_STYLES.indexOf(style) + 1 : 1
        const item: Comp = { type: 26, label, style: s }
        if (s === 3) item.url = id
        else item.custom_id = id
        if (description) item.description = description
        if (emo) item.emoji = emoji(emo)
        if (disabled) item.disabled = true
        groups.at(-1)?.components.push(item)
      },
    }),
    defineFunction({
      name: "$addFileUpload",
      args: [arg.string(), arg.number().optional(), arg.number().optional(), arg.bool().optional()],
      run: (ctx, id, min, max, required) => {
        const c: Comp = { type: 19, custom_id: id, required: required ?? false }
        if (min !== undefined) c.min_values = min
        if (max !== undefined) c.max_values = max
        labelled(ctx, c)
      },
    }),
    defineFunction({
      name: "$addChoice",
      args: [arg.string(), arg.string()],
      run: (ctx, name, value) => {
        const { choices } = build(ctx)
        if (choices.length >= LIMITS.choices)
          throw new DefeatError(`$addChoice: an autocomplete answers with at most ${LIMITS.choices} choices`)
        checkLength("$addChoice", "the choice name", name, LIMITS.choiceText)
        checkLength("$addChoice", "the choice value", value, LIMITS.choiceText)
        choices.push({ name, value })
      },
    }),
    defineFunction({
      name: "$addContainer",
      args: [arg.lazy(), arg.string().optional(), arg.bool().optional()],
      run: (ctx, code, color, spoiler) => {
        const target = v2(ctx)
        const b = build(ctx)
        const box: Comp = { type: 17, components: [], spoiler: spoiler ?? false }
        if (color) {
          const c = parseColor(color)
          if (c === undefined) throw new DefeatError(`Invalid color "${color}", use a hex color like #5865F2`)
          box.accent_color = c
        }
        target.push(box)
        b.box = box
        return nested(code, () => {
          b.box = undefined
          b.row = undefined
        })
      },
    }),
    defineFunction({
      name: "$addFile",
      args: [arg.string(), arg.bool().optional()],
      run: (ctx, url, spoiler) => {
        v2(ctx).push({ type: 13, file: { url }, spoiler: spoiler ?? false })
      },
    }),
    defineFunction({
      name: "$addLabel",
      args: [arg.string(), arg.string().optional(), arg.lazy()],
      run: (ctx, name, description, code) => {
        if (!interactionOf(ctx)) return
        checkLength("$addLabel", "the label", name, LIMITS.modalLabel)
        const b = build(ctx)
        const label: Comp = { type: 18, label: name }
        if (description) label.description = description
        b.label = label
        return nested(code, () => {
          b.modal?.components.push(label)
          b.label = undefined
        })
      },
    }),
    defineFunction({
      name: "$addMediaGallery",
      args: [arg.lazy()],
      run: (ctx, code) => {
        const target = v2(ctx)
        const b = build(ctx)
        const gallery: Comp = { type: 12, items: [] }
        b.gallery = gallery
        return nested(code, () => {
          target.push(gallery)
          b.gallery = undefined
        })
      },
    }),
    defineFunction({
      name: "$addMediaItem",
      args: [arg.string(), arg.string().optional(), arg.bool().optional()],
      run: (ctx, url, description, spoiler) => {
        const { type: _, ...item } = media(url, description, spoiler)
        ;(build(ctx).gallery?.items as unknown[] | undefined)?.push(item)
      },
    }),
    defineFunction({
      name: "$addOption",
      args: [arg.string(), arg.string().optional(), arg.string(), arg.string().optional(), arg.bool().optional()],
      run: (ctx, label, description, value, emo, def) => {
        const o = option(label, value, description, def)
        if (emo) o.emoji = emoji(emo)
        lastOf(ctx, 3)?.options?.push(o)
      },
    }),
    defineFunction({
      name: "$addSection",
      args: [arg.lazy()],
      run: (ctx, code) => {
        const target = v2(ctx)
        const b = build(ctx)
        const section: Comp = { type: 9, components: [] }
        b.section = section
        return nested(code, () => {
          target.push(section)
          b.section = undefined
        })
      },
    }),
    defineFunction({
      name: "$addSeparator",
      brackets: false,
      args: [arg.enum(["Small", "Large"]), arg.bool().optional()],
      run: (ctx, spacing, divider) => {
        const sep: Comp = { type: 14 }
        if (spacing) sep.spacing = spacing === "Large" ? 2 : 1
        if (divider === false) sep.divider = false
        v2(ctx).push(sep)
      },
    }),
    defineFunction({
      name: "$addTextDisplay",
      args: [arg.string()],
      run: (ctx, content) => {
        const b = build(ctx)
        const text: Comp = { type: 10, content }
        if (b.modal) return void b.modal.components.push(text)
        const target = v2(ctx)
        if (b.section) b.section.components?.push(text)
        else target.push(text)
      },
    }),
    defineFunction({
      name: "$addTextInput",
      args: [
        arg.string(),
        arg.string(),
        arg.enum(["Short", "Paragraph"]).optional(),
        arg.bool().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.number().optional(),
        arg.number().optional(),
      ],
      run: (ctx, id, name, style, required, placeholder, value, min, max) => {
        const b = build(ctx)
        if (!b.label) checkLength("$addTextInput", "the label", name, LIMITS.modalLabel)
        const field: Comp = { type: 4, custom_id: id, style: style === "Short" ? 1 : 2, required: required ?? false }
        if (placeholder) field.placeholder = placeholder
        if (value) field.value = value
        if (min) field.min_length = min
        if (max) field.max_length = max
        if (b.label) b.label.component = field
        else b.modal?.components.push({ type: 18, label: name, component: field })
      },
    }),
    defineFunction({
      name: "$addThumbnail",
      args: [arg.string(), arg.string().optional(), arg.bool().optional(), arg.enum(THUMBNAIL_SIZES).optional()],
      run: (ctx, url, description, spoiler, size) => {
        const section = build(ctx).section
        if (!section) return
        const thumb = media(url, description, spoiler)
        if (size) thumb.size = THUMBNAIL_SIZES.indexOf(size)
        section.accessory = thumb
      },
    }),
    defineFunction({
      name: "$deleteActionRow",
      args: [arg.number()],
      run: (ctx, index) => {
        discord(ctx).container.components.splice(index, 1)
      },
    }),
    defineFunction({
      name: "$deleteActionRowFrom",
      args: [...msgArgs, arg.number()],
      run: (ctx, channel, message, index) =>
        editMessage()(ctx, channel, message, (comps) => {
          comps.splice(index, 1)
        }),
    }),
    defineFunction({
      name: "$deleteComponent",
      args: [arg.string()],
      run: (ctx, id) => {
        const b = build(ctx)
        const comps = discord(ctx).container.components as Comp[]
        const removed = removeById(comps, id)
        if (removed?.emptied && removed.parent === b.row) b.row = undefined
      },
    }),
    defineFunction({
      name: "$deleteComponentFrom",
      args: [...msgArgs, arg.string()],
      run: (ctx, channel, message, id) => editMessage()(ctx, channel, message, (comps) => removeById(comps, id)),
    }),
    ...toggles("disable"),
    ...toggles("enable"),
    defineFunction({
      name: "$editButton",
      args: editButtonArgs,
      run: (ctx, old, ...rest) => {
        const btn = findButton(discord(ctx).container.components as Comp[], old)
        if (btn) editButton(btn, ...rest)
      },
    }),
    defineFunction({
      name: "$editButtonOf",
      args: [...msgArgs, ...editButtonArgs],
      run: (ctx, channel, message, old, ...rest) =>
        editMessage("$editButtonOf")(ctx, channel, message, (comps) => {
          const btn = findButton(comps, old)
          if (btn) editButton(btn, ...rest)
        }),
    }),
    defineFunction({
      name: "$editOption",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
      ],
      run: (ctx, old, label, description, value, emo, def) => {
        for (const m of walk(discord(ctx).container.components as Comp[])) {
          const o = m.type === 3 ? m.options?.find((x) => x.label === old) : undefined
          if (!o) continue
          if (label) o.label = label
          if (value) o.value = value
          if (emo) o.emoji = emoji(emo)
          if (description) o.description = description
          if (def !== undefined) o.default = def
          return
        }
      },
    }),
  ],
})
