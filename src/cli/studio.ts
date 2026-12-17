import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

const SELF = "@bydefeat/defeatscript"
export const STUDIO = "@bydefeat/defeat.studio"
export const STUDIO_MISSING = `DefeatStudio is not installed. Run: npm i -D ${STUDIO}`

export function projectRoot(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
      }
      if (pkg.dependencies?.[SELF] || pkg.devDependencies?.[SELF]) return dir
    } catch {}
    if (dirname(dir) === dir) return from
  }
}

export interface StudioOptions {
  cwd: string
  port?: number
  open?: boolean
}

export async function studio(options: StudioOptions): Promise<boolean> {
  const root = projectRoot(options.cwd)
  let resolved: string
  try {
    resolved = createRequire(join(root, "package.json")).resolve(STUDIO)
  } catch {
    console.error(STUDIO_MISSING)
    return false
  }
  const mod = (await import(pathToFileURL(resolved).href)) as {
    startStudio?: (options: { root: string; port: number; open: boolean }) => unknown
  }
  if (typeof mod.startStudio !== "function") throw new Error(`${STUDIO} has no startStudio() export`)
  await mod.startStudio({ root, port: options.port ?? 4747, open: options.open ?? true })
  return true
}
