import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { compile, type Program } from "@/core"
import type { DefeatClient } from "@/discord/client"

export interface SlashCommand {
  data: { name: string; options?: { type: number }[] } & Record<string, unknown>
  code?: string
  type?: "global" | "guild" | "all"
  independent?: boolean
  path?: string
}

interface Leaf {
  kind: "leaf"
  command: SlashCommand
  program: Program
}

interface Branch {
  kind: "branch"
  config: Record<string, unknown>
  children: Map<string, Leaf | Branch>
}

const trees = new WeakMap<DefeatClient, Branch>()

async function loadDir(client: DefeatClient, dir: string, root: Branch | undefined, depth: number): Promise<Branch> {
  const branch: Branch = { kind: "branch", config: {}, children: new Map() }
  const top = root ?? branch
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth === 2) throw new Error(`${path}: slash command folders can only be nested two levels deep`)
      const child = await loadDir(client, path, top, depth + 1)
      if (child.children.size) branch.children.set(entry.name, child)
    } else if (entry.name === "config.json") {
      branch.config = JSON.parse(await readFile(path, "utf8"))
    } else if (/\.(m?js|ts)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      const mod = (await import(pathToFileURL(path).href)) as { default?: SlashCommand }
      if (!mod.default?.data) continue
      const command = { ...mod.default, path }
      if (command.data.options?.some((o) => o.type === 1 || o.type === 2)) {
        throw new Error(`${path}: declare subcommands with folders, not options`)
      }
      const leaf: Leaf = {
        kind: "leaf",
        command,
        program: compile(command.code ?? "", client.registry, { allowUnsafe: client.options.allowUnsafe }),
      }
      ;(command.independent ? top : branch).children.set(command.data.name, leaf)
    }
  }
  return branch
}

export async function loadSlashCommands(client: DefeatClient, dir: string): Promise<number> {
  const tree = await loadDir(client, resolve(dir), undefined, 0)
  trees.set(client, tree)
  return tree.children.size
}

const registers = (leaf: Leaf, type: "global" | "guild") =>
  (leaf.command.type ?? "global") === type || leaf.command.type === "all"

export function slashJSON(client: DefeatClient, type: "global" | "guild"): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const [name, node] of trees.get(client)?.children ?? []) {
    if (node.kind === "leaf") {
      if (registers(node, type)) out.push(node.command.data)
      continue
    }
    const options: Record<string, unknown>[] = []
    for (const [sub, child] of node.children) {
      if (child.kind === "leaf") {
        if (registers(child, type)) options.push({ ...child.command.data, type: 1 })
        continue
      }
      const subs = [...child.children.values()]
        .filter((l): l is Leaf => l.kind === "leaf" && registers(l, type))
        .map((l) => ({ ...l.command.data, type: 1 }))
      if (subs.length)
        options.push({
          ...child.config,
          name: sub,
          description: child.config.description ?? "none",
          type: 2,
          options: subs,
        })
    }
    if (options.length)
      out.push({ ...node.config, name, description: node.config.description ?? "none", type: 1, options })
  }
  return out
}

export const hasSlashCommands = (client: DefeatClient) => (trees.get(client)?.children.size ?? 0) > 0

interface Invocation {
  name?: string
  options?: { name: string; type: number; options?: Invocation["options"] }[]
}

export function findSlash(client: DefeatClient, data: Invocation | undefined): Leaf | undefined {
  const node = data?.name === undefined ? undefined : trees.get(client)?.children.get(data.name)
  if (!node || node.kind === "leaf") return node
  const first = data?.options?.[0]
  const child = first && node.children.get(first.name)
  if (!child || child.kind === "leaf") return child
  const leaf = first?.options?.[0] && child.children.get(first.options[0].name)
  return leaf?.kind === "leaf" ? leaf : undefined
}
