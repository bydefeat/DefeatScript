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

const LOGGERS = {
  Warn: console.warn,
  Deprecated: console.warn,
  Debug: console.debug,
  Info: console.info,
  Error: console.error,
}

export default defineModule({
  name: "logging",
  functions: [
    defineFunction({
      name: "$log",
      args: [arg.string().rest()],
      run: (_ctx, values) => {
        console.log(...values)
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
          }, text),
        )
      },
    }),
    defineFunction({
      name: "$logger",
      args: [arg.enum(Object.keys(LOGGERS)), arg.string()],
      run: (_ctx, type, text) => {
        LOGGERS[type as keyof typeof LOGGERS](`[${new Date().toLocaleString()}] [${type.toUpperCase()}] ${text}`)
      },
    }),
  ],
})
