# Changelog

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
