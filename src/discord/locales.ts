import { readdirSync, readFileSync } from "node:fs"
import { basename, resolve } from "node:path"

export type Messages = { [key: string]: string | Messages }
export type Locales = Record<string, Messages>

export const loadLocales = (source: string | Locales | undefined): Locales => {
  if (source === undefined) return {}
  if (typeof source !== "string") return source
  const locales: Locales = {}
  for (const file of readdirSync(source).filter((f) => f.endsWith(".json"))) {
    const path = resolve(source, file)
    try {
      locales[basename(file, ".json")] = JSON.parse(readFileSync(path, "utf8")) as Messages
    } catch (e) {
      throw new Error(`${path}: ${(e as Error).message}`)
    }
  }
  return locales
}

const tag = (lang: string) => lang.replaceAll("_", "-")

export const matchLocale = (locales: Locales, lang: string | undefined): string | undefined => {
  if (!lang) return undefined
  if (Object.hasOwn(locales, lang)) return lang
  const want = tag(lang)
  const base = want.split("-")[0] as string
  const keys = Object.keys(locales)
  return (
    keys.find((l) => tag(l) === want) ??
    keys.find((l) => tag(l) === base) ??
    keys.find((l) => tag(l).split("-")[0] === base)
  )
}

const pluralForm = (lang: string, count: number) => {
  try {
    return new Intl.PluralRules(tag(lang)).select(count)
  } catch {
    return "other"
  }
}

const lookup = (messages: Messages | undefined, key: string): string | Messages | undefined => {
  if (!messages) return undefined
  if (Object.hasOwn(messages, key)) return messages[key]
  let node: string | Messages | undefined = messages
  for (const part of key.split(".")) {
    if (typeof node !== "object" || !Object.hasOwn(node, part)) return undefined
    node = node[part]
  }
  return node
}

export const translate = (
  locales: Locales,
  langs: string[],
  key: string,
  vars: Record<string, string>,
): string | undefined => {
  for (const lang of langs) {
    let entry = lookup(locales[lang], key)
    if (entry === undefined) continue
    if (typeof entry === "object") {
      const count = Number(vars.count)
      const form = Number.isNaN(count) ? "other" : pluralForm(lang, count)
      entry = vars.count === "0" && typeof entry.zero === "string" ? entry.zero : (entry[form] ?? entry.other)
      if (typeof entry !== "string") continue
    }
    return entry.replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all)
  }
  return undefined
}
