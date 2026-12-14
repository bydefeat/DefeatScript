import { DefeatError } from "@/core"

/**
 * Discord's documented message limits, checked before sending so a script gets an error that names the
 * function's mistake ("embed 1 title is 300 characters, the limit is 256") instead of a bare HTTP 400.
 */
export const LIMITS = {
  content: 2000,
  embeds: 10,
  embedTotal: 6000,
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  footer: 2048,
  author: 256,
  rows: 5,
  rowButtons: 5,
  customId: 100,
  label: 80,
  options: 25,
  placeholder: 150,
  /** components v2: every component counts, nested ones included */
  v2Components: 40,
} as const

const len = (s: unknown) => (typeof s === "string" ? [...s].length : 0)

const over = (what: string, n: number, max: number): never => {
  throw new DefeatError(`${what} is ${n} long, the limit is ${max}`)
}

const atMost = (what: string, value: unknown, max: number) => {
  const n = len(value)
  if (n > max) over(what, n, max)
  return n
}

type Embed = {
  title?: string
  description?: string
  fields?: { name?: string; value?: string }[]
  footer?: { text?: string }
  author?: { name?: string }
}

function checkEmbeds(embeds: Embed[]): void {
  if (embeds.length > LIMITS.embeds) over("the embed list", embeds.length, LIMITS.embeds)
  let total = 0
  embeds.forEach((e, i) => {
    const at = `embed ${i + 1}`
    total += atMost(`${at} title`, e.title, LIMITS.title)
    total += atMost(`${at} description`, e.description, LIMITS.description)
    total += atMost(`${at} footer`, e.footer?.text, LIMITS.footer)
    total += atMost(`${at} author name`, e.author?.name, LIMITS.author)
    const fields = e.fields ?? []
    if (fields.length > LIMITS.fields) over(`${at} field list`, fields.length, LIMITS.fields)
    fields.forEach((f, j) => {
      total += atMost(`${at} field ${j + 1} name`, f.name, LIMITS.fieldName)
      total += atMost(`${at} field ${j + 1} value`, f.value, LIMITS.fieldValue)
    })
  })
  if (total > LIMITS.embedTotal) over("the text of all embeds together", total, LIMITS.embedTotal)
}

type Component = {
  type?: number
  custom_id?: string
  label?: string
  placeholder?: string
  options?: unknown[]
  components?: Component[]
  accessory?: Component
}

function checkComponent(c: Component, at: string): void {
  atMost(`${at} custom ID`, c.custom_id, LIMITS.customId)
  if (c.type === 2) atMost(`${at} label`, c.label, LIMITS.label)
  atMost(`${at} placeholder`, c.placeholder, LIMITS.placeholder)
  if (c.options && c.options.length > LIMITS.options) over(`${at} option list`, c.options.length, LIMITS.options)
}

const count = (list: Component[]): number =>
  list.reduce((n, c) => n + 1 + count(c.components ?? []) + (c.accessory ? 1 : 0), 0)

function checkComponents(components: Component[], v2: boolean): void {
  if (v2) {
    const n = count(components)
    if (n > LIMITS.v2Components) over("the component count", n, LIMITS.v2Components)
  } else if (components.length > LIMITS.rows) over("the action row list", components.length, LIMITS.rows)
  const walk = (list: Component[], path: string) =>
    list.forEach((c, i) => {
      const at = `${path}${i + 1}`
      checkComponent(c, `component ${at}`)
      if (!v2 && c.type === 1) {
        const kids = c.components ?? []
        if (kids.length > LIMITS.rowButtons) over(`action row ${at}`, kids.length, LIMITS.rowButtons)
      }
      if (c.components) walk(c.components, `${at}.`)
      if (c.accessory) checkComponent(c.accessory, `component ${at} accessory`)
    })
  walk(components, "")
}

/** Throws a DefeatError naming the first limit a message body breaks. */
export function checkMessage(body: {
  content?: string
  embeds?: unknown[]
  components?: unknown[]
  flags?: number
}): void {
  atMost("the message content", body.content, LIMITS.content)
  checkEmbeds((body.embeds ?? []) as Embed[])
  checkComponents((body.components ?? []) as Component[], ((body.flags ?? 0) & 32768) !== 0)
}
