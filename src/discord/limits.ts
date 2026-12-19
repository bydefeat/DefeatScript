import { DefeatError } from "@/core"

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
  optionText: 100,
  placeholder: 150,
  v2Text: 4000,
  modalTitle: 45,
  modalLabel: 45,
  choices: 25,
  choiceText: 100,
  v2Components: 40,
  collapsibleItems: 10,
  collapsibleText: 100,
  menuItems: 8,
  menuText: 100,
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
  content?: string
  options?: { label?: string; value?: string; description?: string }[]
  description?: string
  components?: Component[]
  accessory?: Component
  items?: { label?: string; description?: string; components?: Component[] }[]
  groups?: { label?: string; components?: Component[] }[]
}

const SELECTS = [3, 5, 6, 7, 8]

function checkComponent(c: Component, at: string): void {
  atMost(`${at} custom ID`, c.custom_id, LIMITS.customId)
  if (c.type === 2 || c.type === 26) atMost(`${at} label`, c.label, LIMITS.label)
  if (c.type === 26) atMost(`${at} description`, c.description, LIMITS.menuText)
  if (c.type === 24) {
    const items = c.items ?? []
    if (items.length === 0) throw new DefeatError(`${at} is an empty collapsible, add an item to it`)
    if (items.length > LIMITS.collapsibleItems) over(`${at} item list`, items.length, LIMITS.collapsibleItems)
    items.forEach((item, i) => {
      atMost(`${at} item ${i + 1} label`, item.label, LIMITS.collapsibleText)
      atMost(`${at} item ${i + 1} description`, item.description, LIMITS.collapsibleText)
      if (!item.components?.length) throw new DefeatError(`${at} item ${i + 1} is empty, add a component to it`)
    })
  }
  if (c.type === 25) {
    const n = (c.groups ?? []).reduce((total, g) => total + (g.components?.length ?? 0), 0)
    if (n === 0) throw new DefeatError(`${at} is an empty overflow menu, add a menu item to it`)
    if (n > LIMITS.menuItems) over(`${at} item list`, n, LIMITS.menuItems)
  }
  atMost(`${at} placeholder`, c.placeholder, LIMITS.placeholder)
  if (c.options && c.options.length > LIMITS.options) over(`${at} option list`, c.options.length, LIMITS.options)
  c.options?.forEach((o, i) => {
    atMost(`${at} option ${i + 1} label`, o?.label, LIMITS.optionText)
    atMost(`${at} option ${i + 1} value`, o?.value, LIMITS.optionText)
    atMost(`${at} option ${i + 1} description`, o?.description, LIMITS.optionText)
  })
  if (c.type === 1) {
    const kids = c.components ?? []
    if (kids.length === 0) throw new DefeatError(`${at} is an empty action row, add a button or select menu to it`)
    if (kids.length > 1 && kids.some((k) => SELECTS.includes(k.type ?? 0)))
      throw new DefeatError(`${at} mixes a select menu with other components, a select menu needs a row of its own`)
  }
}

const count = (list: Component[]): number =>
  list.reduce(
    (n, c) =>
      n +
      1 +
      count(c.components ?? []) +
      count(c.accessory ? [c.accessory] : []) +
      [...(c.items ?? []), ...(c.groups ?? [])].reduce((m, x) => m + count(x.components ?? []), 0),
    0,
  )

function checkComponents(components: Component[], v2: boolean): void {
  if (v2) {
    const n = count(components)
    if (n > LIMITS.v2Components) over("the component count", n, LIMITS.v2Components)
  } else if (components.length > LIMITS.rows) over("the action row list", components.length, LIMITS.rows)
  let text = 0
  const walk = (list: Component[], path: string) =>
    list.forEach((c, i) => {
      const at = `${path}${i + 1}`
      if (c.type === 10) text += len(c.content)
      checkComponent(c, c.type === 1 ? `action row ${at}` : `component ${at}`)
      if (!v2 && c.type === 1) {
        const kids = c.components ?? []
        if (kids.length > LIMITS.rowButtons) over(`action row ${at}`, kids.length, LIMITS.rowButtons)
      }
      if (c.components) walk(c.components, `${at}.`)
      for (const [j, x] of [...(c.items ?? []), ...(c.groups ?? [])].entries())
        walk(x.components ?? [], `${at}.${j + 1}.`)
      if (c.accessory) {
        checkComponent(c.accessory, `component ${at} accessory`)
        for (const [j, g] of (c.accessory.groups ?? []).entries()) walk(g.components ?? [], `${at}.accessory.${j + 1}.`)
      }
    })
  walk(components, "")
  if (v2 && text > LIMITS.v2Text) over("the text of all text displays together", text, LIMITS.v2Text)
}

export function checkMessage(
  body: {
    content?: string
    embeds?: unknown[]
    components?: unknown[]
    flags?: number
  },
  fn?: string,
): void {
  try {
    atMost("the message content", body.content, LIMITS.content)
    checkEmbeds((body.embeds ?? []) as Embed[])
    checkComponents((body.components ?? []) as Component[], ((body.flags ?? 0) & 32768) !== 0)
  } catch (e) {
    if (fn && e instanceof DefeatError) throw new DefeatError(`${fn}: ${e.reason}`)
    throw e
  }
}

export function checkLength(fn: string, what: string, value: string | undefined, max: number): void {
  const n = len(value)
  if (n > max) throw new DefeatError(`${fn}: ${what} is ${n} long, the limit is ${max}`)
}
