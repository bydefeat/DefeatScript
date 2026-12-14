import { stat } from "node:fs/promises"
import { pathToFileURL } from "node:url"

/**
 * Imports a module file, again only once it has changed on disk.
 *
 * ES modules are never unloaded, so a new cache-busting query on every reload would keep one more copy of
 * every command file in memory each time. Keying the query by modification time and size loads a file once
 * per version: reloading unchanged files reuses the module already loaded.
 */
export async function importFresh<T>(path: string): Promise<T> {
  const info = await stat(path)
  const version = `${Math.trunc(info.mtimeMs)}-${info.size}`
  // Bun ignores the query of a file: URL when caching modules, but not of a plain path; Node needs a URL on Windows
  const specifier = process.versions.bun ? path : pathToFileURL(path).href
  return (await import(`${specifier}?v=${version}`)) as T
}
