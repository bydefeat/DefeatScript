import { stat } from "node:fs/promises"
import { pathToFileURL } from "node:url"

export async function importFresh<T>(path: string): Promise<T> {
  const info = await stat(path)
  const version = `${Math.trunc(info.mtimeMs)}-${info.size}`
  const specifier = process.versions.bun ? path : pathToFileURL(path).href
  return (await import(`${specifier}?v=${version}`)) as T
}
