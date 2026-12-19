# Changelog

## 1.8.0

Discord's new components from December 17, 2026.

- `$addCollapsible[code]` adds a Collapsible (Components V2), at the top level or inside `$addContainer`. Inside it, `$addCollapsibleItem[label;description?;expanded?;code]` adds an item whose code builds the components shown when it is expanded (`$addTextDisplay`, `$addSection`, `$addActionRow`, `$addMediaGallery`, `$addFile`, `$addSeparator`). 1 to 10 items, label and description up to 100 characters, an item needs at least one component.
- `$addOverflowMenu` adds an Overflow Menu to the current action row (next to buttons) or as the accessory of `$addSection`. `$addMenuGroup[label?]` starts a group, `$addMenuItem[id;label;style?;description?;emoji?;disabled?]` adds a Menu Action Item to the last group; `style` is `Default`, `Danger` or `Link` (the ID is then the URL). At most 8 items across all groups. A click arrives like a button click with the item's custom ID, and `$isMenuItem` tells it apart.
- `$addColorPicker[id;required?;default?]` adds a Color Picker inside `$addLabel` in a modal; `default` is a hex color. `$input[id]` returns the chosen color as `#rrggbb`, or nothing when no color was picked.
- `$addThumbnail` takes a fourth argument, the size: `LargeResponsive` (Discord's default), `Large`, `MediumResponsive`, `Medium` or `Small`.
- New enums `ThumbnailSize` and `MenuActionItemStyle`; `$getMessage` component types name `Collapsible`, `OverflowMenu`, `MenuActionItem` and `ColorPicker`.
- `$disableComponents`, `$enableComponents` and `$deleteComponent` also reach components inside collapsible items and overflow menus, and the 40 component limit counts them.

## 1.7.1

- Fixed: `$createInvite` calls without role IDs (`$createInvite[channelID;maxUses?;maxAge?;reason?]`) compile again; 1.6.0 made the role IDs required by mistake.
- Fixed: `defeat dev` no longer starts two bots when a file changes again while the old bot is still shutting down; it restarts once when the old process exits.
- Fixed: renaming, moving or deleting a folder inside the commands folder while watching now drops the old commands and loads the ones at the new path.
- Fixed: locale files named with an underscore (`en_US.json`) match Discord's locales (`en-US`), and plural forms no longer throw for locale names `Intl.PluralRules` does not accept.
- Fixed: under `sandbox`, `$sendSoundboardSound` refuses a `sourceGuildID` of another server instead of playing that server's sounds.
- Fixed: `$createTargetedInvite` without any user ID is an error instead of sending an empty user list.

## 1.7.0

- `$searchMessages[guildID?;content?;property?;separator?;filter=value;...]` searches a server's messages through Discord's message search and returns the ID (or another `$getMessage` property) of each match; `$searchMessagesCount[guildID?;content?;filter=value;...]` returns the total number of matches. Filters use Discord's names (`author_id`, `channel_id`, `mentions`, `has`, `pinned`, `min_id`, `max_id`, `limit`, `offset`, `sort_by`, `sort_order`, `include_nsfw`...), repeat a filter for several values, and an unknown filter is an error. While Discord is still indexing the server it waits for `retry_after` and tries up to 3 times, then fails with `Discord is still indexing this server's messages`. The bot needs Read Message History; under `sandbox` a script searches only its own server.

## 1.6.0

- `$bulkBan[guildID;deleteSeconds?;reason?;userID;...]` bans many users at once through Discord's bulk ban, 200 per request, and returns how many were banned.
- `$sendSoundboardSound[channelID;soundID;sourceGuildID?]` plays a soundboard sound in the voice channel the bot is in.
- `$guildOnboarding[guildID?]` and `$guildWelcomeScreen[guildID?]` return the guild's onboarding and welcome screen as JSON; `$editGuildOnboarding[guildID;json;reason?]` and `$editGuildWelcomeScreen[guildID;json;reason?]` change them with Discord's own fields.
- `$createInvite` takes role IDs after the reason; members who join through the invite get those roles. `$createTargetedInvite[channelID;maxUses?;maxAge?;reason?;userID;...]` makes an invite only the given users can accept.
- Monetization: `$getSKUs[property?;separator?]` lists the app's SKUs, `$getSKUSubscriptions[skuID;userID?;property?;separator?]` and `$getSKUSubscription[skuID;subscriptionID;property?]` read subscriptions, `$createTestEntitlement[skuID;ownerID;Guild|User?]` and `$deleteTestEntitlement[entitlementID]` manage test entitlements. They act on the whole app, so they are `admin` and refused under `sandbox`.
- Translated replies: the new `locales` client option takes a folder of `<language>.json` files or an object of languages, and `defaultLocale` (`"en"` by default) names the fallback. `$t[key;name=value;...]` looks a key up by dot path (`shop.items`), fills `{name}` placeholders, and picks a plural form (`one`, `other`, also `zero` for 0, as `Intl.PluralRules` names them) from `count=`. It tries the guild's language set with `$setGuildLanguage`, then the interaction user's locale, the guild's locale, then `defaultLocale`; `vi-VN` matches `vi.json`. A key found in no language gives back the key.
- `$setGuildLanguage[lang?;guildID?]` keeps a guild's language in the store (empty resets it, a language that is not loaded fails), `$guildLanguage[guildID?]` gives the language `$t` uses, `$languages[separator?]` lists the loaded ones. Under `sandbox` each guild sets only its own language.
- `loadLocales(folder)` and the `Locales`/`Messages` types are exported.
- `defeat dev [entry]` runs the bot for development. Changed command files (`.ds`, `.js`, `.ts`) in the `commands` folder reload in place without reconnecting the gateway; any other `.js`, `.ts`, `.json` or `.env` change restarts the process. The entry defaults to `main` in `package.json`, else `index.ts`, `index.js`, `src/index.ts` or `src/index.js`. `node_modules`, `dist` and hidden folders are not watched.
- The new `watch` client option (or `DEFEAT_WATCH=1`) reloads a command file of the `commands` folder when it changes, prints one line per reload, and adds and removes commands as files appear and go. A file that fails to load or compile prints `file:line:col message` and keeps its previous commands.
- `replaceFileCommands(commands, path)` replaces only the commands of one file. `loadCommandFile(path)` loads one command file.

## 1.5.3

- `login()` fails at once with `No bot token: pass token, for example token: process.env.DISCORD_TOKEN, and set it in .env` when `token` is missing or blank. It used to call Discord first and fail with a bare `Discord API 401: Unauthorized`.

## 1.5.2

- Fixed: command files (`.js`, `.ts`) failed to load on Windows under Node when something had set `process.versions.bun`, as test tools and simulators do. Bun is now detected from `globalThis.Bun`.

## 1.5.1

- Fixed: sending files failed on Node. The request timeout grows with the file size and could be a fraction of a millisecond, which Node's `AbortSignal.timeout` refuses. Every timeout passed to it is now rounded up to a whole number.

## 1.5.0

- Tracing: the new `trace` client option records every function call of a run with its arguments, result or error, signal and time, as `TraceEvent`s (exported from `@bydefeat/defeatscript` and `/core`). `trace: true` writes every command to `.defeat/trace.jsonl` as JSON Lines, rotated at 10 MB with one old file kept; `{ commands, file, console, sink }` picks commands or event types, the file, a printed tree per run, or a function of your own. `DEFEAT_TRACE=rank,shop` (or `*`) and `DEFEAT_TRACE_FILE` turn it on without changing code when the option is not given. `$async` code and timers stay in the run that started them. Values are cut to 200 characters, the bot token, `$env` values and `Authorization` headers show as `***`, and a run stops recording after 5000 calls with one `truncated` event. With tracing off a call costs one property check more.
- `run()` takes `trace: { emit, command?, file?, secrets? }`; `formatTrace(events)` prints events as an indented tree.
- `defeat trace [file] [--last] [--command <name>]` prints a trace file as trees, with times and where each error happened.
- `defeat studio [--port <n>] [--no-open]` starts DefeatStudio (`@bydefeat/defeat.studio`, installed separately) for the project in the working directory.
- `defeat`, `defeat -h` and `defeat --help` print the usage and exit with 0.

## 1.4.0

- Sandbox: each guild runs at most 120 `$setTimeout` and `$setInterval` ticks a minute (`tenantLimits.timerTicks`, also in `$sandboxUsage`/`$sandboxLimit`), and each tick counts against `runs` while it runs. Before, ticks were not counted at all: each got a fresh 100 000-step budget, so a guild's 1 000 timers could keep the CPU busy without end and hold 1 000 runs at once while its commands were held to 25. A tick past either quota is skipped and reported to `onError` once until one of its ticks runs again; the interval stays set and carries on when the quota frees. A refused `$setTimeout` does not run.

## 1.3.0

- The variables, arrays and JSON of one run hold at most `memoryLimit` characters in all (new client and `run()` option; 64 million by default, 32 million under `sandbox`). Before, a script could keep any number of 10-million-character values, so `$arrayCreate[a]$loop[1000;$arrayPush[a;$repeat[x;10000000]]]` ran the bot out of memory. Past the limit the run fails with a `limit` error that `$try` does not catch.
- `$loop` and `$while` stop as soon as their output passes 10 million characters, instead of building it in full and checking it at the end.
- Checking a script with many errors takes linear time: each error used to scan the source from the start for its line and column. Operators in a condition after an escaped character (`$if[\[ab == c;...]`) are located at their real place.
- Sandbox: each guild sends at most 20 gateway commands a minute (`tenantLimits.gatewayCommands`, also in `$sandboxUsage`/`$sandboxLimit`). Before, one guild could fill a shard's queue with `$leaveVC` in a loop and hold back every other guild's voice commands for hours.
- Sandbox: `$joinVC` refuses a voice channel of another guild. A DM's scripts see only their own DM channel in the cache, not the other users' DMs. Refused webhook and invite lookups count against the guild's `invalidRequests`.
- `$schedule` refuses a name over 200 characters and a `$useChannel` that is not a channel ID, so a schedule cannot store megabytes outside the store quota.
- Extensions can claim a guild's voice connection through `client.voiceGuards` (`(guildId) => string | undefined`). While one returns a name, `$joinVC` and `$leaveVC` fail there instead of breaking the extension's connection.
- `client.destroy()` during `login()` stops the login: no shard connects afterwards, `login()` rejects instead of waiting forever, and logging in again opens one session, not two. Logging in again after `destroy()` loads a command folder once instead of adding every command a second time. Shards still waiting to connect no longer keep the process alive after `destroy()`.
- Gateway: a reconnect request (op 7) or a resumable invalid session (op 9) backs off like a lost connection instead of reconnecting at once in a loop. The 115 commands a minute hold for any 60 seconds, not per fixed window, and commands wait until identify or resume is sent.
- A global rate limit no longer delays interaction callbacks, which Discord does not count against it.

## 1.2.1

- Voice (DAVE): a member joining or leaving during an epoch transition no longer leaves the bot's audio undecryptable until the next transition.

## 1.2.0

- `$else` and `$elseIf` outside `$ifx` are a compile error. Before, `$if[true;a]$else[b]` gave `ab`: outside `$ifx` there is no chain, so `$else` always ran.
- `$try` and silent calls (`$#func`) no longer catch the step limit or the time limit, so `$try[$while[true;x];caught]` fails instead of carrying on.
- `$httpRequest` throws on network errors (DNS, refused connection, timeout) instead of returning nothing.
- Errors from functions name the function and where it was called: `$jsonParse[nope]` fails with `$jsonParse: Invalid JSON (at 1:1)`.
- Numbers in conditions follow the same rule as numbers in variables: `$if[0x10 == 16]` is false, as `$get[x] == 16` already was for `x` holding `0x10`.
- `DefeatError` has a `code`. Checker and parser errors set it to `unknown-function`, `unsafe`, `admin`, `arity`, `arg-type`, `unknown-enum`, `syntax`, `unclosed-bracket` or `nesting`; the step and time limits set `limit`.
- `defeat check --extension <package>` loads an extension's functions through its `definitions()` export, as the language server does. `defeat check` imports `.js` and `.ts` command files, so it runs their top-level code.
- `$replaceRegex` blocks the bot for at most `regexLimits.perRun` (1000 ms) in total per run, on top of `regexLimits.timeout` per call. Past that it fails.
- `$encrypt` derives its key with a random salt and writes it in front of the result (`v2:` then hex). `$decrypt` still reads text from older versions.
- `$cpu`, `$cpuArch`, `$cpuCores`, `$cpuModel`, `$cpuSpeed`, `$nodeVersion`, `$os`, `$osUptime`, `$ram` and `$ramTotal` are `admin`: under `sandbox` they are refused when the code is compiled.
- `$async`, `$setTimeout` and `$setInterval` code keeps the `$setTimezone`/`$setCalendar` settings and the pending `$httpAddHeader`/`$httpSetBody`/form of the code that started it.
- `$advancedBar` with a max of 0 is empty (or full when the current value is above 0) instead of full. `$round` with a very large or very negative number of decimals no longer returns `NaN`. `$jsonSet[name;key;value]` creates the object when the variable does not exist yet.
- Extensions: a function that replaces a built-in or another extension's function is reported through `onError` unless the extension lists its name in the new `overrides`. It still replaces it.
- Extensions can have a `destroy(client)` hook; `client.destroy()` calls it for every extension whose `setup` ran. Calling `login()` again while logged in returns the same login instead of running `setup` and opening the shards a second time.
- `login()` resolves even when syncing slash commands fails (the error goes to `onError`), and it fails and disconnects when a shard sends no READY within `loginTimeout` (120 s by default).
- Gateway close code 4014 names the privileged intents the bot asked for (MessageContent, GuildMembers, GuildPresences) and where to enable them.
- Gateway commands (presence, voice state, member requests) are queued to stay under Discord's 120 per minute per shard.
- Members and messages are cached (at most `Cache.maxMembers` = 10 000 and `Cache.maxMessages` = 2 000, least recently seen dropped first), so `$oldMember`, `$oldMessage`, `addedRoles` and `removedRoles` work. `addedRoles`/`removedRoles` are empty when the member was not cached, instead of listing every role. The members of a guild follow joins, updates and leaves instead of staying as GUILD_CREATE sent them.
- `guildMemberAvailable` fires when a member update arrives for a member that was not cached.
- The reply of an `interactionCreate` command counts against the guild's sandbox quota.
- `$awaitMessage` and `$awaitComponent` skip users outside `restrictions`, and `$awaitMessage` skips the bot's own messages, as the collectors do.
- `$eval[code;true]` allows unsafe functions when `allowUnsafe` is on. A code that does not compile fails with a `DefeatError`.
- More failed requests are recorded for `$lastError`: `$createScheduledEvent`, `$applicationCommandID`, `$applicationCommandCount`, `$entitlementConsume`, `$pruneMembers`, `$createRole`, the emoji and sticker owner, the bot's own profile functions, and every channel function that answers nothing on failure.
- Lists without a separator are arrays everywhere. `$memberRoles`, `$memberFlags`, `$memberPerms`, `$platform`, `$roleMembers`, `$userBadges`, `$selectMenuValues`, `$input`, `$commandNames`, `$getMessageReactionUsers` and the other functions that joined with `, ` by default now return an array; pass `, ` to get the old text.
- `$channelMembers` reads every page of a guild's members instead of the first 1000.
- `$addTextDisplay` inside a modal no longer marks the next message as Components V2.
- `$ban`, `$unban`, `$isBanned`, `$dm` and `$setVoiceMute`/`$setVoiceUnmute`/`$setVoiceDeaf`/`$setVoiceUndeaf` use the user of the event when the user is left empty.
- `$addPermissionOverwrite` drafts live in the run's data, so a draft made in `$async` reaches `$createChannel`.
- `$deleteGuild` is `admin`. `$leaveGuild[guild?]` leaves a guild without fetching it first; `$guildLeave` stays as its old name.
- A DELETE that is retried after a network error or a 5xx and then answers 404 counts as done. A `/` in the query string of a request is allowed.
- Reloading commands on Bun replaces the module of a changed file instead of keeping every version in memory.
- DAVE (voice encryption) uses the channel being joined when the voice server update comes before the voice state update.

## 1.1.0

- Colours: `$convertColor` (`$parseColor`), `$isColor`, `$hexToRgb`, `$hexToRgba`, `$hexToHsl`, `$rgbToHex`, `$rgbaToHex`, `$rgbToHsl`, `$hslToHex`, `$hslToRgb`, `$mixColors`, `$lighten`, `$darken` and `$invertColor`. They read Discord colour names, `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `0x` hex, `rgb()`, `rgba()`, `hsl()`, `hsla()` and colour ints, and write `hex`, `hexa`, `rgb`, `rgba`, `hsl`, `int` or `array`. An invalid colour is an error.
- Embed, container and role colours take the same forms, `rgb()`, `hsl()`, `#rgba` and `#rrggbbaa` included (the alpha is dropped).

## 1.0.2

- License: GNU LGPL 3.0 or later (was LGPL 2.1). `LICENSE` holds the LGPL 3.0 and `COPYING` the GPL 3.0 it builds on.

## 1.0.1

- The `defeat` command is installed with the package again: npm dropped it from 1.0.0 because of how its path was written.

## 1.0.0

First stable release.

- **Language.** `$func[a;b]` scripts are parsed, type-checked and compiled to closures when the bot starts: unknown functions, wrong argument counts, bad types and enum values fail with a line and column before the bot goes online. Conditions, loops, `$try`, local functions, `$async`, variables with scopes.
- **Over 1100 functions and 86 gateway events**: messages, embeds, components (V1 and V2), slash and prefix commands, members, roles, channels, threads, polls, voice, webhooks, automod, audit logs, HTTP, websockets, JSON, arrays, regex, math, time, buffers.
- **No discord.js.** Its own gateway (sharding, resume, reconnect), REST client (bucket hashes, global limit, 429 handling, a guard against Discord's invalid-request IP ban) and cache.
- **Collectors and pagination**: `$createComponentCollector`, `$createMessageCollector`, `$paginate`.
- **Schedules** that survive restarts, cooldowns, stores (memory, SQLite on Bun and Node, or your own).
- **Safe by default**: function tiers (`unsafe`, `admin`), network checks after DNS resolution and on every redirect, limits on steps, time, call depth, text, arrays, buffers, big integers, pending async work, regex time (in a worker) and replacement size.
- **Sandbox mode** for bots that run code written by the servers they are in: every request, gateway command, cache read, store, timer, socket, collector and schedule is confined to the guild, with per-guild quotas (`tenantLimits`).
- **Command line**: `defeat check` for CI, `defeat migrate` (function name case, old condition syntax), `defeat docs`, `defeat --version`.
- **Runs on Bun, Node 22.13+ and Deno 2.**
