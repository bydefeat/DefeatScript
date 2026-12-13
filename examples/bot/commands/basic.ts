import type { Command } from "@bydefeat/defeatscript"

export default [
  { name: "ping", code: "Pong! $ping ms" },
  { name: "say", aliases: ["echo"], code: "$if[$argCount == 0;Usage: !say <text>;$message]" },
  {
    name: "info",
    code: "$reply$title[$username]$description[You sent $argCount argument(s)]$color[#5865F2]$timestamp",
  },
] satisfies Command[]
