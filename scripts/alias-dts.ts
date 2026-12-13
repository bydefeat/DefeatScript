import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const dist = "dist"

for (const entry of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
  if (!entry.endsWith(".d.ts")) continue
  const file = join(dist, entry)
  const source = readFileSync(file, "utf8")
  const output = source.replace(
    /(from\s+|import\()(["'])@\/([^"']+)\2/g,
    (_, prefix: string, quote: string, path: string) => {
      const target = existsSync(join(dist, `${path}.d.ts`)) ? `${path}.js` : `${path}/index.js`
      let rel = relative(dirname(file), join(dist, target)).replaceAll("\\", "/")
      if (!rel.startsWith(".")) rel = `./${rel}`
      return `${prefix}${quote}${rel}${quote}`
    },
  )
  if (output !== source) writeFileSync(file, output)
}
