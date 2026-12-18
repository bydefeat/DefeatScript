#!/usr/bin/env node
import { writeFile } from "node:fs/promises"
import { relative } from "node:path"
import process from "node:process"
import { checkFiles } from "@/cli/check"
import { dev } from "@/cli/dev"
import { docs } from "@/cli/docs"
import { migrateFiles } from "@/cli/migrate"
import { studio } from "@/cli/studio"
import { traceReport } from "@/cli/trace"
import { VERSION } from "@/core/version"
import { traceFiles } from "@/discord/trace"

const USAGE = `Usage:
  defeat check [dir|files...] [--unsafe] [--json] [--extension <package>...]
    (imports and so runs .js and .ts command files to read their commands)
  defeat migrate <dir|files...> [--write]
  defeat docs [--out file]
  defeat trace [file] [--last] [--command <name>]
    (prints traced runs as trees, file defaults to ${traceFiles.path})
  defeat studio [--port <n>] [--no-open]
  defeat dev [entry]
    (runs the bot, reloads command files in place and restarts on other changes)
  defeat --version
  defeat --help`

const [command, ...argv] = process.argv.slice(2)
const flags = new Set<string>()
const positional: string[] = []
let out: string | undefined
let only: string | undefined
let port: number | undefined
const extensions: string[] = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] as string
  if (a === "--out") out = argv[++i]
  else if (a === "--extension") extensions.push(argv[++i] ?? "")
  else if (a === "--command") only = argv[++i]
  else if (a === "--port") port = Number(argv[++i])
  else if (a.startsWith("--")) flags.add(a)
  else positional.push(a)
}
const rel = (path: string) => relative(process.cwd(), path) || path

const main = async () => {
  if (command === "check") {
    const { files, commands, errors } = await checkFiles(
      positional.length ? positional : ["."],
      { allowUnsafe: flags.has("--unsafe") },
      extensions,
    )
    if (flags.has("--json")) console.log(JSON.stringify({ files, commands, errors }, null, 2))
    else {
      for (const e of errors)
        console.log(
          `${rel(e.path)}:${e.line}:${e.col} ${e.message}${e.exact ? "" : ` (in command ${e.command ?? "?"}, position within its code)`}`,
        )
      console.log(`${errors.length} error(s) in ${commands} command(s), ${files} file(s)`)
    }
    if (errors.length) process.exitCode = 1
  } else if (command === "migrate" && positional.length) {
    const write = flags.has("--write")
    const results = await migrateFiles(positional, write)
    let problems = 0
    for (const r of results) {
      if (!r.diff.length && !r.notes.length) continue
      console.log(rel(r.path))
      for (const { before, after } of r.diff) {
        const a = before.split("\n")
        const b = after.split("\n")
        a.forEach((line, k) => {
          if (line !== b[k]) console.log(`  - ${line}\n  + ${b[k] ?? ""}`)
        })
      }
      for (const n of r.notes) {
        if (n.problem) problems++
        console.log(`  ${rel(r.path)}:${n.line}:${n.col} ${n.problem ? "cannot convert: " : ""}${n.message}`)
      }
    }
    const changed = results.filter((r) => r.changed).length
    console.log(`${changed} file(s) ${write ? "rewritten" : "would change (use --write)"}, ${problems} problem(s)`)
    if (problems) process.exitCode = 1
  } else if (command === "--version" || command === "-v" || command === "version") {
    console.log(VERSION)
  } else if (command === "docs") {
    const json = JSON.stringify(docs(), null, 2)
    if (out) await writeFile(out, `${json}\n`)
    else console.log(json)
  } else if (command === "trace") {
    const file = positional[0] ?? traceFiles.path
    const report = await traceReport(file, { last: flags.has("--last"), command: only })
    if (report === undefined) {
      console.error(`defeat: no trace file at ${file}; turn tracing on with DEFEAT_TRACE=* or the trace client option`)
      process.exitCode = 1
    } else console.log(report || `No traced runs${only ? ` of ${only}` : ""} in ${file}`)
  } else if (command === "dev") {
    if (!dev({ cwd: process.cwd(), entry: positional[0] })) process.exitCode = 1
  } else if (command === "studio") {
    if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port < 65536))
      throw new Error("--port needs a port number")
    if (!(await studio({ cwd: process.cwd(), port, open: !flags.has("--no-open") }))) process.exitCode = 1
  } else {
    console.log(USAGE)
    if (command !== undefined && command !== "help" && command !== "--help" && command !== "-h") process.exitCode = 1
  }
}

main().catch((e) => {
  console.error(`defeat: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
})
