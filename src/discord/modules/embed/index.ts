import type { APIEmbed } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"
import { parseColor } from "@/discord/views"

const embed = (ctx: Ctx, index = 0): APIEmbed => {
  if (!Number.isInteger(index) || index < 0 || index > 9)
    throw new DefeatError(`Embed index must be a whole number from 0 to 9, got ${index}`)
  return discord(ctx).container.embed(index)
}

const color = (text: string): number => {
  const c = parseColor(text)
  if (c === undefined) throw new DefeatError(`Invalid color "${text}", use a hex color like #5865F2`)
  return c
}

const setter = (name: string, apply: (e: APIEmbed, value: string) => void) =>
  defineFunction({
    name,
    args: [arg.string(), arg.number().optional()],
    run: (ctx, value, index) => {
      apply(embed(ctx, index), value)
    },
  })

export default defineModule({
  name: "embed",
  functions: [
    setter("$description", (e, v) => {
      e.description = v || undefined
    }),
    setter("$color", (e, v) => {
      e.color = v ? color(v) : undefined
    }),
    setter("$image", (e, v) => {
      e.image = v ? { url: v } : undefined
    }),
    setter("$thumbnail", (e, v) => {
      e.thumbnail = v ? { url: v } : undefined
    }),
    setter("$embedURL", (e, v) => {
      e.url = v || undefined
    }),
    defineFunction({
      name: "$title",
      args: [arg.string(), arg.string().optional(), arg.number().optional()],
      run: (ctx, title, url, index) => {
        const e = embed(ctx, index)
        e.title = title || undefined
        if (url) e.url = url
      },
    }),
    defineFunction({
      name: "$footer",
      args: [arg.string(), arg.string().optional(), arg.number().optional()],
      run: (ctx, text, icon, index) => {
        embed(ctx, index).footer = text ? { text, icon_url: icon || undefined } : undefined
      },
    }),
    defineFunction({
      name: "$author",
      args: [arg.string(), arg.string().optional(), arg.string().optional(), arg.number().optional()],
      run: (ctx, name, icon, url, index) => {
        embed(ctx, index).author = name ? { name, icon_url: icon || undefined, url: url || undefined } : undefined
      },
    }),
    defineFunction({
      name: "$addField",
      args: [arg.string(), arg.string(), arg.bool().optional(), arg.number().optional()],
      run: (ctx, name, value, inline, index) => {
        const e = embed(ctx, index)
        e.fields = [...(e.fields ?? []), { name, value, inline: inline ?? false }]
      },
    }),
    defineFunction({
      name: "$deleteField",
      args: [arg.number(), arg.number().optional()],
      run: (ctx, field, index) => {
        embed(ctx, index).fields?.splice(field, 1)
      },
    }),
    defineFunction({
      name: "$editField",
      args: [
        arg.number(),
        arg.string().optional(),
        arg.string().optional(),
        arg.bool().optional(),
        arg.number().optional(),
      ],
      run: (ctx, i, name, value, inline, index) => {
        const field = embed(ctx, index).fields?.[i]
        if (!field) return
        if (name) field.name = name
        if (value) field.value = value
        if (inline !== undefined) field.inline = inline
      },
    }),
    defineFunction({
      name: "$timestamp",
      brackets: false,
      args: [arg.number().optional(), arg.number().optional()],
      run: (ctx, ms, index) => {
        embed(ctx, index).timestamp = new Date(ms || Date.now()).toISOString()
      },
    }),
  ],
})
