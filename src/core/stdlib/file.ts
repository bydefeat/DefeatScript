import type { Stats } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { arg, defineFunction, defineModule } from "@/core/define"

const encoding = (e?: string) => (e || "utf8") as BufferEncoding

const stat = (name: string, pick: (s: Stats) => number) =>
  defineFunction({ name, tier: "unsafe", args: [arg.string()], run: async (_ctx, p) => pick(await fs.stat(p)) })

const is = (name: string, check: (s: Stats) => boolean, lstat = false) =>
  defineFunction({
    name,
    // even probing paths tells a script about the host's filesystem, like reading it does
    tier: "unsafe",
    args: [arg.string()],
    run: (_ctx, p) => (lstat ? fs.lstat(p) : fs.stat(p)).then(check, () => false),
  })

export default defineModule({
  name: "file",
  functions: [
    defineFunction({
      name: "$appendFile",
      tier: "unsafe",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (_ctx, p, text, e) => fs.appendFile(p, text, encoding(e)),
    }),
    defineFunction({
      name: "$copyFile",
      tier: "unsafe",
      args: [arg.string(), arg.string()],
      run: (_ctx, from, to) => fs.cp(from, to, { recursive: true }),
    }),
    defineFunction({
      name: "$deleteFile",
      tier: "unsafe",
      args: [arg.string()],
      run: (_ctx, p) => fs.rm(p, { recursive: true }),
    }),
    stat("$fileAccessedAt", (s) => s.atimeMs),
    stat("$fileBlockCount", (s) => s.blocks),
    stat("$fileBlockSize", (s) => s.blksize),
    stat("$fileChangedAt", (s) => s.ctimeMs),
    stat("$fileCreatedAt", (s) => s.birthtimeMs),
    stat("$fileModifiedAt", (s) => s.mtimeMs),
    stat("$fileSize", (s) => s.size),
    is("$fileExists", () => true),
    is("$isDirectory", (s) => s.isDirectory()),
    is("$isFile", (s) => s.isFile()),
    is("$isSymbolicLink", (s) => s.isSymbolicLink(), true),
    defineFunction({
      name: "$mkdir",
      tier: "unsafe",
      args: [arg.string()],
      run: async (_ctx, p) => {
        await fs.mkdir(p)
      },
    }),
    defineFunction({
      name: "$mktdir",
      tier: "unsafe",
      args: [arg.string()],
      run: (_ctx, prefix) => fs.mkdtemp(prefix),
    }),
    defineFunction({
      name: "$moveFile",
      tier: "unsafe",
      args: [arg.string(), arg.string()],
      run: async (_ctx, from, to) => {
        await fs.cp(from, to, { recursive: true })
        await fs.rm(from, { recursive: true })
      },
    }),
    defineFunction({ name: "$pathExtensionName", args: [arg.string()], run: (_ctx, p) => path.extname(p) }),
    defineFunction({ name: "$pathJoin", args: [arg.string().rest()], run: (_ctx, paths) => path.join(...paths) }),
    defineFunction({
      name: "$pathResolve",
      // a relative path resolves against the bot's working directory, which is the host's to know
      tier: "unsafe",
      args: [arg.string().rest()],
      run: (_ctx, paths) => path.resolve(...paths),
    }),
    defineFunction({
      name: "$readDir",
      tier: "unsafe",
      args: [arg.string(), arg.string().optional(), arg.string().optional()],
      run: async (_ctx, p, sep, e) => {
        const names = await fs.readdir(p, { encoding: encoding(e) })
        return sep ? names.join(sep) : names
      },
    }),
    defineFunction({
      name: "$readFile",
      tier: "unsafe",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, p, e) => fs.readFile(p, { encoding: encoding(e) }),
    }),
    defineFunction({
      name: "$renameFile",
      tier: "unsafe",
      args: [arg.string(), arg.string()],
      run: (_ctx, from, to) => fs.rename(from, to),
    }),
    defineFunction({
      name: "$symlink",
      tier: "unsafe",
      args: [arg.string(), arg.string()],
      run: (_ctx, target, link) => fs.symlink(target, link),
    }),
    defineFunction({
      name: "$truncateFile",
      tier: "unsafe",
      args: [arg.string(), arg.number()],
      run: (_ctx, p, length) => fs.truncate(p, length),
    }),
    defineFunction({
      name: "$writeFile",
      tier: "unsafe",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: (_ctx, p, text, e) => fs.writeFile(p, text, encoding(e)),
    }),
  ],
})
