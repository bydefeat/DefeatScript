import { arg, defineFunction, defineModule } from "@/core/define"

const COLORS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]
const STYLES: Record<string, [number, number]> = {
  bold: [1, 22],
  dim: [2, 22],
  italic: [3, 23],
  underline: [4, 24],
  inverse: [7, 27],
  hidden: [8, 28],
  strikethrough: [9, 29],
  gray: [90, 39],
  grey: [90, 39],
  bgGray: [100, 49],
}
COLORS.forEach((c, i) => {
  const bg = `bg${c[0]?.toUpperCase()}${c.slice(1)}`
  STYLES[c] = [30 + i, 39]
  STYLES[`${c}Bright`] = [90 + i, 39]
  STYLES[bg] = [40 + i, 49]
  STYLES[`${bg}Bright`] = [100 + i, 49]
})

/** Longest message a script writes to the console in one call, in characters */
export const MAX_LOG = 4000

/**
 * Script text made safe for a terminal, and cut to MAX_LOG characters: escape sequences (colors,
 * cursor moves, clearing the screen, window titles) and other control characters are removed, so a
 * guild's script cannot rewrite or hide what the bot's console shows. Newlines and tabs are kept.
 */
export const sanitize = (text: string): string => {
  const end = Math.min(text.length, MAX_LOG * 4)
  const code = (i: number) => text.charCodeAt(i)
  /** index after a control string (OSC, DCS, ...) starting at i: up to BEL, ST or ESC \\ */
  const skipString = (i: number) => {
    for (; i < end; i++) {
      const c = code(i)
      if (c === 0x07 || c === 0x9c) return i + 1
      if (c === 0x1b) return code(i + 1) === 0x5c ? i + 2 : i
    }
    return i
  }
  /** index after a CSI sequence whose parameters start at i */
  const skipCsi = (i: number) => {
    while (i < end && code(i) >= 0x20 && code(i) <= 0x3f) i++
    return i < end && code(i) >= 0x40 && code(i) <= 0x7e ? i + 1 : i
  }
  let out = ""
  let from = 0
  let i = 0
  while (i < end && out.length + (i - from) <= MAX_LOG) {
    const c = code(i)
    // printable, a tab or a newline
    if ((c >= 0x20 && c < 0x7f) || c > 0x9f || c === 0x09 || c === 0x0a) {
      i++
      continue
    }
    out += text.slice(from, i)
    if (c === 0x1b) {
      const n = text.charAt(i + 1)
      if (n === "[") i = skipCsi(i + 2)
      else if ("]P^_X".includes(n) && n !== "") i = skipString(i + 2)
      else i += 2
    } else if (c === 0x9b) i = skipCsi(i + 1)
    else if (c === 0x90 || c === 0x98 || c >= 0x9d) i = skipString(i + 1)
    else i++
    from = i
  }
  out += text.slice(from, i)
  if (i >= text.length && out.length <= MAX_LOG) return out
  return `${out.slice(0, MAX_LOG)}… (truncated, ${text.length} characters in all)`
}

/** Looked up when called, so a console replaced after this module loaded is the one written to */
const LOGGERS = {
  Warn: "warn",
  Deprecated: "warn",
  Debug: "debug",
  Info: "info",
  Error: "error",
} as const

export default defineModule({
  name: "logging",
  functions: [
    defineFunction({
      name: "$log",
      args: [arg.string().rest()],
      run: (_ctx, values) => {
        console.log(sanitize(values.join(" ")))
      },
    }),
    defineFunction({
      name: "$chalkLog",
      args: [arg.string(), arg.string().rest()],
      run: (_ctx, text, styles) => {
        console.log(
          styles.reduce((t, s) => {
            const code = Object.hasOwn(STYLES, s) ? STYLES[s] : undefined
            return code ? `\x1b[${code[0]}m${t}\x1b[${code[1]}m` : t
          }, sanitize(text)),
        )
      },
    }),
    defineFunction({
      name: "$logger",
      args: [arg.enum(Object.keys(LOGGERS)), arg.string()],
      run: (_ctx, type, text) => {
        console[LOGGERS[type as keyof typeof LOGGERS]](
          `[${new Date().toLocaleString()}] [${type.toUpperCase()}] ${sanitize(text)}`,
        )
      },
    }),
  ],
})
