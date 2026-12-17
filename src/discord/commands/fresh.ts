import { stat } from "node:fs/promises"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const versions = new Map<string, string>()

export async function importFresh<T>(path: string): Promise<T> {
  const info = await stat(path)
  const version = `${Math.trunc(info.mtimeMs)}-${info.size}`
  if (!("Bun" in globalThis)) return (await import(`${pathToFileURL(path).href}?v=${version}`)) as T
  if (versions.get(path) !== version) {
    delete createRequire(import.meta.url).cache[path]
    versions.set(path, version)
  }
  return (await import(path)) as T
}
