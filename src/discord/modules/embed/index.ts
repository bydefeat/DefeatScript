import type { APIEmbed } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"

const embed = (ctx: Ctx): APIEmbed => discord(ctx).container.embed

const parseColor = (text: string): number => {
  const hex = text.replace(/^#/, "")
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new DefeatError(`Invalid color "${text}", use a hex color like #5865F2`)
  return Number.parseInt(hex, 16)
}

const setter = (name: string, apply: (e: APIEmbed, value: string) => void) =>
  defineFunction({
    name,
    args: [arg.string()],
    run: (ctx, value) => {
      apply(embed(ctx), value)
    },
  })

export default defineModule({
  name: "embed",
  functions: [
    setter("$title", (e, v) => {
      e.title = v
    }),
    setter("$description", (e, v) => {
      e.description = v
    }),
    setter("$color", (e, v) => {
      e.color = parseColor(v)
    }),
    setter("$image", (e, v) => {
      e.image = { url: v }
    }),
    setter("$thumbnail", (e, v) => {
      e.thumbnail = { url: v }
    }),
    setter("$embedURL", (e, v) => {
      e.url = v
    }),
    defineFunction({
      name: "$footer",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, text, icon) => {
        embed(ctx).footer = { text, icon_url: icon }
      },
    }),
    defineFunction({
      name: "$author",
      args: [arg.string(), arg.string().optional()],
      run: (ctx, name, icon) => {
        embed(ctx).author = { name, icon_url: icon }
      },
    }),
    defineFunction({
      name: "$addField",
      args: [arg.string(), arg.string(), arg.bool().optional()],
      run: (ctx, name, value, inline) => {
        const e = embed(ctx)
        e.fields = [...(e.fields ?? []), { name, value, inline }]
      },
    }),
    defineFunction({
      name: "$timestamp",
      args: [arg.number().optional()],
      run: (ctx, ms) => {
        embed(ctx).timestamp = new Date(ms ?? Date.now()).toISOString()
      },
    }),
  ],
})
