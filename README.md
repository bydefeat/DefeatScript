<p align="center">
  <img src=".github/icon.svg" alt="DefeatScript" width="128" height="128">
</p>

<h1 align="center">@bydefeat/defeatscript</h1>

<p align="center">
  A small, fast scripting language for Discord bots. You write the bot's behaviour as text with <code>$functions</code>, and DefeatScript compiles it once and runs it against Discord's API.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@bydefeat/defeatscript"><img alt="npm version" src="https://img.shields.io/npm/v/%40bydefeat%2Fdefeatscript?style=for-the-badge&labelColor=18181b&color=ff3000&logo=npm&label=npm"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/bydefeat/DefeatScript?style=for-the-badge&labelColor=18181b&color=71717a"></a>
  <a href="https://discord.defeat.vn"><img alt="Discord" src="https://img.shields.io/badge/Discord-Join%20us-5865F2?style=for-the-badge&labelColor=18181b&logo=discord&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://docs.defeat.vn/defeatscript">Documentation</a> ·
  <a href="https://www.npmjs.com/package/@bydefeat/defeatscript">npm</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

```nginx
$title[Profile]$description[Hello <@$authorID>]$color[#5865F2]$addField[Coins;$getUserVar[coins;;0];true]
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/example-dark.svg">
  <img src=".github/example-light.svg" alt="The reply in Discord: an embed titled Profile that says Hello to the author and shows their coins">
</picture>

- **Compiled, checked ahead of time.** Every command is parsed and type-checked when the bot starts, so unknown functions, wrong argument counts and bad enum values fail with a line and column before the bot goes online. `defeat check` runs the same check in CI.
- **Over 1200 functions** for messages, embeds, components, slash commands, members, roles, channels, threads, polls, voice, webhooks, automod, audit logs, HTTP, JSON, arrays, math, time and more. It also covers 86 gateway events.
- **No discord.js.** It ships its own gateway client (sharding, resume, reconnect backoff), REST client and cache. Its only dependency is `discord-api-types`. The REST client:
  - follows Discord's rate limit buckets, so routes that share one wait for each other instead of getting 429s;
  - keeps the whole bot under the global limit of 50 requests a second, interaction callbacks aside;
  - counts refused requests (401, 403, 429) and pauses before the 10 000 in 10 minutes at which Discord bans the bot's IP for an hour;
  - times out stalled requests and retries idempotent ones.
- **Safe by default:**
  - Steps, nesting depth and run time are limited.
  - Functions that touch the host are refused unless you enable them.
  - Private and local network addresses are refused.
  - A regex that backtracks too long is stopped after 250 ms instead of freezing the process.
- **Sandbox mode.** It confines each script to the guild it runs for, for bots that run code written by the servers they are in.
- **Runs on Bun, Node 22.13+ and Deno 2.**

## Install

```sh
bun add @bydefeat/defeatscript
```

or `npm install @bydefeat/defeatscript`.

## Quick start

```ts
import { DefeatClient } from "@bydefeat/defeatscript"

const client = new DefeatClient({
  token: process.env.DISCORD_TOKEN!,
  prefixes: ["!"],
  commands: [
    { name: "ping", code: "Pong! $ping ms" },
    { name: "say", aliases: ["echo"], code: "$onlyIf[$argCount > 0;Usage: !say <text>]$message" },
    { type: "guildMemberAdd", code: "$useChannel[123456789012345678]Welcome $event.user.username!" },
  ],
})

await client.login()
```

What a command's code produces is sent as the reply. That includes its text and any embed, component or file the code adds. A command that produces nothing sends nothing.

`commands` can also be a folder. Each `.ds` file there is one command named after the file. Each `.js`/`.ts` file default-exports a command or an array of them:

```ts
// commands/basic.ts
import type { Command } from "@bydefeat/defeatscript"

export default [
  { name: "ping", code: "Pong! $ping ms" },
  { name: "info", code: "$reply$title[$username]$description[You sent $argCount argument(s)]$timestamp" },
] satisfies Command[]
```

A command has these fields:

| Field | Meaning |
| --- | --- |
| `name` | The prefix command name. |
| `aliases` | Other names for the same command. |
| `code` | The script. |
| `type` | An event name instead of a prefix command, such as `messageCreate` (the default), `guildMemberAdd`, `interactionCreate` or `clientReady`. The client asks Discord only for the intents its commands need. |
| `allowBots` | Let messages from bots run this command. |
| `guildOnly` | Ignore the command in DMs. |
| `respondOnEdit` | Run the command again when its message is edited. |

## The language

| Syntax | Meaning |
| --- | --- |
| `text $fn[a;b] text` | Text is output as is. A call is replaced by its result. |
| `$fn` | A call without arguments. Brackets are optional when every argument is. |
| `$jsonParse[...].user.name` | Reads a property of the result. |
| `$!fn[...]` | Runs the call but outputs nothing. |
| `$#fn[...]` | If the call fails, stops the command quietly instead of reporting the error. |
| `\;` `\]` `\[` `\$` `\\` | Escapes. The escaped character is plain text. |

```nginx
$let[name;Alice]Hi $get[name]                     → Hi Alice
$if[$get[n] == 3 && 2 > 1;three;other]           → other
$if["a b" == "a b";same;different]               → same
$math[2 * (3 + 4)]                               → 14
$loop[3;$get[i] ;i]                              → 3 2 1
$try[$jsonParse[nope];failed: $get[err];err]     → failed: Invalid JSON
```

- **Conditions** (`$if`, `$onlyIf`, `$while`, `$arrayFilter`, ...) support:
  - Comparisons: `==`, `!=`, `<`, `<=`, `>`, `>=`.
  - Combinators: `&&`, `||` and `!`.
  - Parentheses.
  - Quoted operands with spaces, such as `"a b"`.
- **Control flow:**
  - `$loop` and `$while` repeat code.
  - `$break`, `$continue`, `$return` and `$stop` leave loops and commands.
  - `$try` catches errors.
  - `$async` runs code in the background.
  - `$wait[5s]` pauses the run.
  - `$setTimeout` and `$setInterval` schedule code.
- **Variables:**
  - `$let`/`$get` hold values for the current run.
  - `$setUserVar`, `$setGuildVar` and `$setGlobalVar` store them in the client's store.
  - In a DM, guild variables belong to that DM channel.
- **Failures you can inspect.** Functions that answer `false` or nothing when Discord refuses (`$ban`, `$kick`, `$memberAddRoles`, ...) record why. `$lastError` returns that reason in the same run, and `$lastError[status]` returns its HTTP status:

```nginx
$if[$ban[$guildID;$mentioned[0];spam] == false;Could not ban: $lastError;Banned]
```

- **Limits are checked before sending.** A message whose content, embeds, fields, buttons, select menus (options, one menu per row) or Components V2 text break one of Discord's limits fails with an error that names the part and the limit, and so do components added to an existing message (`$addButtonTo`, `$addActionRowTo`, ...), modal titles and labels, and autocomplete choices. You get that instead of a bare HTTP 400.

`$useChannel[id]` changes where the reply and `$send`/`$sendMessage` go. `$channelID` and every function that reads the event's channel still use the channel the event happened in.

## Slash commands

Set `applicationCommands` to a folder.

- Each file default-exports `{ data, code, type? }`, where `data` is the command as Discord's API describes it.
- Folders become subcommand groups, with an optional `config.json` for the group's description.
- Commands are registered globally when the bot starts. A command with `type: "guild"` is left out of that list. `$registerGuildApplicationCommands[guild?]` registers the guild ones in one guild. `type: "all"` puts a command in both lists.

```ts
// slash/add.ts
export default {
  data: { name: "add", description: "Adds one", options: [{ name: "n", description: "A number", type: 4 }] },
  code: "$math[$option[n] + 1]",
}
```

Buttons, select menus and modals run commands with `type: "interactionCreate"`. Their `name` is matched against the component's custom ID:

```ts
{ name: "hello", code: "$addActionRow$addButton[greet;Say hi;Primary]Click it" },
{ type: "interactionCreate", name: "greet", code: "Hi <@$authorID>!$ephemeral" },
```

Responses to one interaction run one after another, so two handlers never both send the first response. After `$defer` the "thinking…" message stays until something answers it, so `$async` code, timers and `$schedule` can reply later within the interaction token's 15 minutes.

## Collectors and pagination

A collector runs code for every matching event, for a while, without a command of its own:

```nginx
$createComponentCollector[messageID;filter?;code;time;max?;end?]
$createMessageCollector[channelID;filter?;code;time;max?;end?]
```

- `filter` is a condition checked on each event, in that event's context (`$customID`, `$authorID`, `$message`, ...). Leave it empty to take every event.
- `code` runs once per collected event, as if a command ran for it: what it outputs is sent to the channel (messages) or answers the click (components). A click the code does not answer, or whose code fails, is acknowledged for you, so it never shows "This interaction failed". Clicks are handled at once, each within Discord's 3 seconds; messages one after another, in order.
- It stops after `time`, or once `max` events were collected. `end` then runs once; `$collectedCount` and `$collectorEndReason` (`time`, `limit` or `stopped`) tell it why.
- It returns its ID: `$stopCollector[id]` ends it at once.
- Its code sees the variables where it was made, like `$setTimeout`. Each event gets its own step budget.
- A message collector never collects the bot's own messages, so what its code sends cannot feed it.
- Under `sandbox` a collector sees only its own guild's (or DM's) events, and its code runs as that guild. Each client, and under sandbox each guild, runs at most 100 collectors and paginators at once; `destroy()` stops them all without their end code.

```nginx
$addActionRow$addButton[vote;Vote;Primary]Votes open for one minute
$let[id;$createComponentCollector[$messageID;;$interactionReply[Counted!]$ephemeral;1m;;Votes: $collectedCount]]
```

`$paginate[time;page1;page2;...]` sends the first page with ⏮ ◀ `1/n` ▶ ⏭ buttons and turns pages on click for `time`. Each page is code, so a page can set embeds, fields and components of its own:

```nginx
$paginate[5m;
  $title[Rules 1/2]$description[Be kind];
  $title[Rules 2/2]$description[No spam]
]
```

- Only the user who ran the command can turn the pages. Anyone else gets a private note.
- In an interaction it is the reply. Elsewhere it is a message in the current channel (or the one `$useChannel` picked).
- When the time is up its buttons go grey, after the click being handled is answered. An ephemeral paginator is greyed through the command's own reply.

## Custom functions

```ts
import { arg, DefeatClient, defineFunction } from "@bydefeat/defeatscript"

const shout = defineFunction({
  name: "$shout",
  description: "Upper-cases text and adds exclamation marks",
  args: [arg.string(), arg.number().optional()],
  run: (_ctx, text, times) => text.toUpperCase() + "!".repeat(times ?? 1),
})

new DefeatClient({ token, functions: [shout], commands: [{ name: "hi", code: "$shout[hello;3]" }] })
// !hi → HELLO!!!
```

- **Argument types:**
  - `string`, `number`, `bool` and `any`.
  - `enum([...])`.
  - `array`.
  - `lazy`: code the function runs when it wants, like the branches of `$if`.
  - `expr`: a condition.
- **Modifiers:** `.optional()` and `.rest()`.
- **Checked at compile time:** arguments are checked against these types, so a `number` argument given `abc` is an error before the bot starts.
- **Tier:** `tier: "unsafe"` marks a function that touches the host, and `tier: "admin"` one that acts on the whole bot.

## Extensions

```ts
import { defeatDB } from "@bydefeat/defeat.db"
import { defeatCanvas } from "@bydefeat/defeat.canvas"

new DefeatClient({ token, extensions: [defeatDB({ path: "bot.sqlite" }), defeatCanvas()] })
```

The official extensions are:

- [DefeatDB](https://github.com/bydefeat/DefeatDB): SQLite, PostgreSQL, MySQL or MongoDB variables, leaderboards and cooldowns.
- [DefeatCanvas](https://github.com/bydefeat/DefeatCanvas): images, rank and welcome cards, GIFs.
- [DefeatMusic](https://github.com/bydefeat/DefeatMusic): music from a Lavalink server, with queues, loops and filters.

The [language server](https://github.com/bydefeat/DefeatLSP) checks and completes their functions too.

An extension is `{ name, functions?, overrides?, events?, store?, setup?, destroy? }`; build one with `defineExtension`. `setup` runs once when `login()` first runs, `destroy` when `client.destroy()` runs. A function with the name of a built-in or an earlier extension's function replaces it; list such names (with the `$`) in `overrides`, otherwise the client reports a warning through `onError`.

## Storage

Variables, cooldowns and scheduled tasks live in the client's `store`. The default `memoryStore()` forgets everything on restart. `sqliteStore()` uses `bun:sqlite` on Bun and `node:sqlite` elsewhere. It runs in WAL mode, waits for locks, and sweeps expired keys periodically:

```ts
import { DefeatClient, sqliteStore } from "@bydefeat/defeatscript"

new DefeatClient({ token, store: await sqliteStore("bot.sqlite") })
```

Any object with `get`, `set(key, value, ttl?)`, `delete` and `list(prefix)` can be a store. Its methods may return Promises.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `token` | required | The bot token. |
| `prefixes` | none | Prefixes of prefix commands; the longest match wins. Entries may be scripts, such as `$getGuildVar[prefix]`. |
| `prefixCaseInsensitive` | `false` | Match prefixes regardless of case. |
| `commands` | none | An array of commands or a folder. |
| `applicationCommands` | none | Folder of slash commands. |
| `functions` | none | Custom functions or modules. |
| `locales` | none | A folder of `<language>.json` files (`locales/en.json`, `locales/vi.json`) or an object `{ en: {...}, vi: {...} }` of messages for `$t`. |
| `defaultLocale` | `"en"` | The language `$t` falls back to. |
| `extensions` | none | Extensions. |
| `store` | `memoryStore()` | Where variables and cooldowns are kept. |
| `allowUnsafe` | `false` | Allow `unsafe` functions: files, processes, `$exec`, `$eval` of JavaScript. |
| `allowPrivateNetwork` | `false` | Let scripts reach localhost, LAN and link-local addresses with `$httpRequest`, `$ws`, image and audio URLs. Off by default, because a script could otherwise read cloud metadata or the host's own services. |
| `sandbox` | `false` | Confine every script to the guild it runs for, see below. |
| `tenantLimits` | see below | Under `sandbox`: `{ requests, gatewayCommands, runs, storeKeys, storeBytes, schedules, invalidRequests, timerTicks }` each guild (and each DM) may use. `Infinity` turns one off. |
| `timeout` | none (60 000 under `sandbox`) | Milliseconds one script run may take. Timers and `$async` code get the same budget for each of their runs. `0` turns it off. |
| `memoryLimit` | 64 000 000 (32 000 000 under `sandbox`) | Characters one run may hold in its variables, arrays and JSON. |
| `restrictions` | none | `{ userIDs?, guildIDs? }`: only these users or guilds can use the bot. |
| `allowBots` | `false` | Let messages from bots run commands. |
| `respondOnEdit` | none | Milliseconds after a message is sent during which editing it runs its command again. |
| `trackInvites` | `false` | Track invite uses for the invite functions. |
| `shards` | Discord's recommendation | Number of shards. |
| `intents` | from the commands | Gateway intents. By default, the ones the command types need. |
| `onError` | log | Receives errors of commands, events and detached code. |
| `onRateLimit` | none | Told of every rate limit Discord answers with (429): route, bucket, wait, scope. |
| `loginTimeout` | `120000` | Milliseconds `login()` waits for every shard's READY (plus 5 s per extra start wave) before it gives up and disconnects. |
| `trace` | off | `true` or `{ commands?, file?, console?, sink? }`: record every function call of the chosen commands, see [Tracing](#tracing). |
| `watch` | off (`DEFEAT_WATCH=1` turns it on) | With `commands` set to a folder: reload a command file in place when it changes, without reconnecting. A file that fails to compile keeps its previous commands. |

## Tracing

Tracing records every function call a command makes: its arguments, what it returned or threw, and how long it took.

```ts
new DefeatClient({ token, commands: "./commands", trace: { commands: ["rank", "shop"] } })
```

- `trace: true` traces every command into `.defeat/trace.jsonl` (relative to the working directory).
- `commands` keeps only the listed command names or event types (`messageCreate`, `clientReady`, ...).
- `file` writes JSON Lines to that path. The file moves to `<file>.1` when it passes 10 MB, so at most one old file is kept.
- `console: true` prints each run as an indented tree when it ends; `sink: (event) => {}` gets every event. With only `console` or `sink`, no file is written unless `file` is set too.
- Without the option, the environment can turn it on: `DEFEAT_TRACE=rank,shop` (or `*` for everything) writes `.defeat/trace.jsonl`, `DEFEAT_TRACE_FILE` picks another path. An explicit `trace` option, `false` included, wins over both.

Each line of the file is one `TraceEvent`:

```ts
interface TraceEvent {
  run: string // one id per command run; $async code and timers it starts keep it
  command: string
  file?: string // the command file, absolute
  id: number // 1, 2, 3... in the order calls started
  parent: number // id of the calling function, 0 at the top
  fn: string // "$sum", or "truncated" once a run passes 5000 calls
  span: { start: number; end: number } // offsets in the command's code
  depth: number
  args: string[]
  result?: string
  error?: string
  signal?: "break" | "continue" | "return" | "stop"
  ms: number
}
```

Values are cut to 200 characters. The bot token, the values of `$env` and `Authorization` headers given to the `$http...` functions appear as `***`. A run stops recording after 5000 calls with one `truncated` event and carries on. Traces hold what users sent the bot, so keep them off when not debugging and add `.defeat/` to `.gitignore`. Only the bot's owner turns tracing on, through the option or the environment; scripts cannot, under `sandbox` too.

`defeat trace` prints a recorded file as trees:

```text
run 3aa0aab3 · rank · commands/rank.ds · 2.48 ms
  $let[n;5] → "" (1.29 ms)
    $sum[2;3] → "5" (0.79 ms)
  $if[$get[n] > 4;$toUpperCase[big]] → "BIG" (0.66 ms)
    $get[n] → "5" (0.08 ms)
    $toUpperCase[big] → "BIG" (0.05 ms)
  $jsonParse[{bad] ✗ $jsonParse: Invalid JSON (at 3:1) at commands/rank.ds 3:1 (0.52 ms)
```

## Security

- **Tiers.**
  - `safe` functions are always allowed.
  - `unsafe` functions need `allowUnsafe`. They are refused when the script is compiled, not when it runs.
  - `$eval` compiles its text without unsafe functions even when `allowUnsafe` is on, because that text is usually user input. `$eval[code;true]` allows them when `allowUnsafe` is on.
- **Limits.**
  - A run stops after 100 000 steps. `$async` code takes its steps from the same budget, so a loop of `$async` cannot multiply it.
  - Calls nest at most 200 levels deep in the source, and one condition holds at most 1 000 operators. At run time at most 500 calls run inside one another (`callLimits.frames`), so a deep recursion ends with a clear error before the engine's own stack runs out, on Node as on Bun.
  - Each client (and under `sandbox` each guild) runs at most 1 000 timers and 50 sockets at once, has at most 1 000 `$async` blocks and `$wait`s waiting at once, and takes at most 50 `$wsOn` listeners per socket (`Resources.limits`). A socket counts from the moment `$ws` starts opening it. An interval skips a tick while its previous tick is still running.
  - Code a fork runs right away (a `$paginate` page) continues its caller's call depth, so recursion through it still ends at `maxDepth`.
  - `timeout` bounds its time, and is checked on every step: a run that never waits still stops on time.
  - No call returns, and no text joins into, a string over 10 million characters or an array over 1 million items. No variable holds a longer array either (`$textSplit`, `$arrayConcat`, `$arrayPush`...). `$inflate` stops at that size while it unpacks, and big integers stop at about 24 000 digits (`$separateBigint` too).
  - Text is checked while it is built, not after: an array that holds the same array many times over, written as JSON, and a replacement such as `$replaceRegex[...;$&$&$&...]` stop as soon as they pass the limit.
  - One run and its `$async` code hold at most 64 MiB of buffers in all (16 MiB each).
  - The variables, arrays and JSON of one run hold at most `memoryLimit` characters in all (64 million, 32 million under `sandbox`); each array item counts one more. Past it the run fails with a `limit` error.
  - `$log`, `$chalkLog` and `$logger` write at most 4 000 characters per call, and drop terminal escape sequences and control characters from the script's text.
- **Network.**
  - Every URL a script fetches is checked after DNS resolution, and checked again on every redirect.
  - Private, loopback and link-local addresses are refused unless `allowPrivateNetwork` is set.
  - Plain `http` connects to the address that was checked, so a host name that changes its answer (DNS rebinding) cannot reach an internal service such as cloud metadata. Over `https` such a host fails certificate validation. Behind an `HTTP_PROXY` the proxy resolves names instead.
  - A redirect to another origin drops `Authorization`, `Cookie` and `Proxy-Authorization`.
  - Response bodies are capped at 25 MiB.
  - `$ws` resolves the host again when it connects, so plain `ws://` is allowed only to IP addresses; use `wss://` for host names. `allowPrivateNetwork` lifts this.
- **Regex.** A JavaScript regex cannot be interrupted. Patterns like `(a+)+$`, `(a|a)*$` or `\w*\w*\w*x` take exponential or high polynomial time on text that almost matches. `$replaceRegex` therefore runs any pattern that can backtrack (one with `*`, `+`, `?`, `{` or `|`), on text of any length, in a worker thread, and so does any long pattern over long text (text length times pattern length over 10 million). Starting a worker is not counted against the limit. The bot waits for that worker at most `regexLimits.timeout` (250 ms, exported from `@bydefeat/defeatscript/core`) or what is left of the run's `timeout`, then stops it and reports an error. Where worker threads are unavailable it falls back to refusing nested quantifiers.
- **Sandbox.** With `sandbox: true` each guild's scripts act as if the bot were only in that guild:
  - Discord requests and gateway commands must target that guild. This includes the script's reply and its `$deleteIn`, and scheduled code, which runs as the guild that scheduled it.
  - Channels named in a request body must be that guild's too: a reply or forward's `message_reference`, a voice move's or stage's `channel_id`, and a follow's `webhook_channel_id`. `$joinVC` joins only the guild's own voice channels.
  - DM channels take only a new message, typing and a look at the channel. Another guild's scripts cannot read a user's DM history with the bot, or edit or delete the bot's messages there.
  - The cache shows only that guild: `$guildCount`, `$guildNames`, `$botCount`, channel, user and emoji lookups, and so on. A DM's scripts see only their own DM channel.
  - Each DM channel is a tenant of its own. `$awaitMessage`, `$awaitComponent`, `$awaitModalSubmit`, collectors and `$paginate` only see events of the script's own guild, or of its own DM.
  - Timers and sockets are kept per guild (and per DM), and invites are checked to belong to the guild before they are deleted.
  - Guild arguments that name another guild are refused.
  - Stored variables are kept per guild, and DefeatDB data is too.
  - Admin functions (the bot's profile and status, global commands, `$botDestroy`, ...) and unsafe functions are refused at compile time.
  - A run takes at most a minute unless `timeout` says otherwise.
  - Each guild (and each DM) has quotas, so one busy or hostile server cannot take the bot's shared capacity from the others. Defaults, changed with `tenantLimits`:

    | Limit | Default | Past it |
    | --- | --- | --- |
    | `requests` | 300 Discord requests a minute | the request fails, like any refused request (`$lastError` says why) |
    | `gatewayCommands` | 20 gateway commands a minute (voice joins and leaves, member requests) | the function fails |
    | `runs` | 25 script runs at once, each `$setTimeout` and `$setInterval` tick included | the run is refused and reported to `onError` |
    | `storeKeys` | 10 000 stored keys | the write fails |
    | `storeBytes` | 10 MB of stored keys and values | the write fails |
    | `schedules` | 100 schedules waiting (`$schedule`) | `$schedule` fails |
    | `invalidRequests` | 1 000 of its requests refused by Discord (401, 403, 429) in 10 minutes | its requests fail until the 10 minutes are over, so one guild cannot bring the whole bot near Discord's IP ban |
    | `timerTicks` | 120 `$setTimeout` and `$setInterval` ticks a minute | the tick is skipped and reported to `onError` once until one of its ticks runs again; an interval stays set and carries on when the minute is over, a `$setTimeout` does not run. A tick refused by `runs` is handled the same way |

    `$sandboxUsage[requests|gatewayCommands|runs|storeKeys|storeBytes|schedules|invalidRequests|timerTicks]` and `$sandboxLimit[...]` let a server's scripts see where they stand. Store quotas cover the client's `store`; DefeatDB keeps its own data within the same limits, counted separately.

## Command line

```sh
defeat check [dir|files...] [--unsafe] [--json]   # compile every command and report errors with line:column
defeat migrate <dir|files...> [--write]           # fix function name case and old condition syntax, preview without --write
defeat docs [--out file]                          # every function, event and enum as JSON
defeat trace [file] [--last] [--command <name>]   # print traced runs as trees (file: .defeat/trace.jsonl)
defeat studio [--port <n>] [--no-open]            # open DefeatStudio for this project (port 4747)
defeat dev [entry]                                # run the bot, reload command files in place, restart on other changes
defeat --version                                  # the installed version
defeat --help                                     # this list
```

`defeat dev` runs the entry file (default: `main` in `package.json`, else `index.ts`, `index.js`, `src/index.ts` or `src/index.js`) with `DEFEAT_WATCH=1`. Changed `.ds`, `.js` and `.ts` files in the `commands` folder reload in place and keep the gateway session; each reload prints one line, and a file that fails to compile prints `file:line:col message` and keeps its previous version. Any other `.js`, `.ts`, `.json` or `.env` change restarts the process. `node_modules`, `dist` and hidden folders are not watched.

`defeat studio` starts [DefeatStudio](https://www.npmjs.com/package/@bydefeat/defeat.studio) from the project that uses DefeatScript (the nearest `package.json` listing `@bydefeat/defeatscript` above the working directory). Install it first with `npm i -D @bydefeat/defeat.studio`.

`defeat check` imports `.js` and `.ts` command files to read their commands, so it runs their top-level code: only check files you trust. Add `--extension <package>` (once per extension, for example `--extension @bydefeat/defeat.db`) so the functions of DefeatDB, DefeatCanvas, DefeatMusic or your own extension are known; it calls the package's `definitions()` export, as the language server does.

## Without Discord

The language works on its own:

```ts
import { compile, Registry, run, stdlib } from "@bydefeat/defeatscript/core"

const registry = new Registry(...stdlib)
await run(compile("Hello $toUpperCase[world]!", registry)) // "Hello WORLD!"
```

`run` accepts the following options:

- `data`, available to functions as `ctx.data`.
- `maxSteps` and `maxDepth`.
- `timeout`, or a `signal` to cancel the run.
- `net`, the network policy.
- `trace: { emit, command?, file?, secrets? }`, to receive a `TraceEvent` for every call; `secrets` are shown as `***`. `formatTrace(events)` prints them as a tree.

## Upgrading

- Cooldowns of `$userCooldown`, `$guildCooldown`, `$channelCooldown` and `$memberCooldown` are now stored under keys no other command or ID list can produce. Cooldowns running when you upgrade start over once.
- Guild variables used in a DM now belong to that DM channel instead of being shared by every DM.
- After `$defer`, the "thinking…" message is no longer deleted when the script ends without a reply. `$async` code, timers and `$schedule` can still answer it.
- Under `sandbox`, DM channels accept only sending, and the cache shows a script only its own guild.
- Under `sandbox`, each DM channel is its own tenant: stored keys of DM scripts move from the prefix `tenant:dm:` to `tenant:dm-<channel id>:`, and DefeatDB data follows. Data saved in DMs before the upgrade is not visible there any more.
- `1.50 == $get[x]` is now true when `x` holds the text `1.50`: a number and a text that spells the same number in decimal (`1.50`, `007`, `1e3`) are equal. `0x10` and `0b10000` are not 16. `$arrayUnique` drops exactly what `$arrayIncludes` calls equal.
- Text such as `$get[file].txt` keeps `.txt` when the value is text; before, it was read as a property and lost.
- JSON integers too large for a number (snowflakes) are kept as their exact digits, as text, in `$httpRequest` results too.
- A local function's parameters no longer overwrite a variable of the same name where the function was defined, and `$setTimeout`/`$setInterval` code sees the variables of the place it was set (a `$loop`'s variable included).
- `$ws` refuses plain `ws://` to host names unless `allowPrivateNetwork` is set.
- `$pathResolve` is now `unsafe`: it reveals the bot's working directory.
- `$httpRequest` refuses a GET or HEAD with a body, which before silently returned nothing.
- A modal built after `$defer` or a reply is no longer sent (Discord refuses it); the reply is. `$showModal` then records an error for `$lastError`.
- The SQLite store keeps `NaN` and `Infinity` as their text instead of `null`.

## Development

```sh
bun install
bun test
bun run typecheck
bun run lint
bun run build && bun run smoke   # the built package on Node
```

## License

[LGPL-3.0-or-later](LICENSE): the GNU Lesser General Public License, version 3 or (at your option) any later version. It adds permissions to the GNU General Public License version 3, in [COPYING](COPYING).
