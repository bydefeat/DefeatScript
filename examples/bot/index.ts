import { DefeatClient } from "@bydefeat/defeatscript"

const token = process.env.DISCORD_TOKEN
if (!token) throw new Error("Set DISCORD_TOKEN")

const client = new DefeatClient({
  token,
  prefixes: ["!"],
  commands: `${import.meta.dirname}/commands`,
})

await client.login()
console.log(`Logged in as ${client.user?.username}`)
