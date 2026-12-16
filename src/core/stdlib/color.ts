import { arg, defineFunction, defineModule } from "@/core/define"
import { DefeatError } from "@/core/syntax/ast"

export const NAMED_COLORS: Record<string, number> = {
  Default: 0x000000,
  White: 0xffffff,
  Aqua: 0x1abc9c,
  Green: 0x57f287,
  Blue: 0x3498db,
  Yellow: 0xfee75c,
  Purple: 0x9b59b6,
  LuminousVividPink: 0xe91e63,
  Fuchsia: 0xeb459e,
  Gold: 0xf1c40f,
  Orange: 0xe67e22,
  Red: 0xed4245,
  Grey: 0x95a5a6,
  Navy: 0x34495e,
  DarkAqua: 0x11806a,
  DarkGreen: 0x1f8b4c,
  DarkBlue: 0x206694,
  DarkPurple: 0x71368a,
  DarkVividPink: 0xad1457,
  DarkGold: 0xc27c0e,
  DarkOrange: 0xa84300,
  DarkRed: 0x992d22,
  DarkGrey: 0x979c9f,
  DarkerGrey: 0x7f8c8d,
  LightGrey: 0xbcc0c0,
  DarkNavy: 0x2c3e50,
  Blurple: 0x5865f2,
  Greyple: 0x99aab5,
  DarkButNotBlack: 0x2c2f33,
  NotQuiteBlack: 0x23272a,
}

export type RGBA = [number, number, number, number]

const fromInt = (n: number): RGBA => [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

const channel = (s: string, full: number): number =>
  s.endsWith("%") ? (Number(s.slice(0, -1)) / 100) * full : Number(s)

const hslToRGB = (h: number, s: number, l: number): [number, number, number] => {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return [f(0), f(8), f(4)]
}

export const rgbToHSL = ([r, g, b]: RGBA): [number, number, number] => {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B)
  const min = Math.min(R, G, B)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return [(h * 60 + 360) % 360, s, l]
}

export const parseRGBA = (text: string): RGBA | undefined => {
  const t = text.trim()
  const lower = t.toLowerCase()
  const named = Object.entries(NAMED_COLORS).find(([k]) => k.toLowerCase() === lower)
  if (named) return fromInt(named[1])
  let m = /^(?:#|0x)?([0-9a-f]{6})$|^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(t)
  if (m) {
    const c = fromInt(Number.parseInt((m[1] ?? m[2]) as string, 16))
    if (m[3]) c[3] = Number.parseInt(m[3], 16) / 255
    return c
  }
  m = /^#?([0-9a-f]{3})$|^#([0-9a-f]{4})$/i.exec(t)
  if (m) {
    const [r, g, b, a] = [...((m[1] ?? m[2]) as string)].map((c) => Number.parseInt(c + c, 16)) as number[]
    return [r as number, g as number, b as number, a === undefined ? 1 : a / 255]
  }
  if (/^\d+$/.test(t)) return Number(t) <= 0xffffff ? fromInt(Number(t)) : undefined
  m = /^(rgba?|hsla?)\(\s*([^)]*)\)$/i.exec(t)
  if (!m) return undefined
  const parts = (m[2] as string).split(/\s*[,/]\s*|\s+/).filter(Boolean)
  if (parts.length < 3 || parts.length > 4 || parts.some((p) => !/^-?[\d.]+(%|deg)?$/.test(p))) return undefined
  const alpha = parts[3] === undefined ? 1 : clamp(channel(parts[3], 1), 0, 1)
  const [p0, p1, p2] = parts as [string, string, string]
  if ((m[1] as string).toLowerCase().startsWith("rgb")) {
    const [r, g, b] = [p0, p1, p2].map((p) => Math.round(clamp(channel(p, 255), 0, 255))) as number[]
    return [r as number, g as number, b as number, alpha]
  }
  const h = ((Number.parseFloat(p0) % 360) + 360) % 360
  const [r, g, b] = hslToRGB(h, clamp(channel(p1, 100), 0, 100) / 100, clamp(channel(p2, 100), 0, 100) / 100)
  return [Math.round(r), Math.round(g), Math.round(b), alpha]
}

export const toRGBA = (text: string, fn: string): RGBA => {
  const c = parseRGBA(text)
  if (!c) throw new DefeatError(`${fn}: "${text}" is not a colour`)
  return c
}

export const COLOR_FORMATS = ["hex", "hexa", "rgb", "rgba", "hsl", "int", "array"] as const
export type ColorFormat = (typeof COLOR_FORMATS)[number]

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0")
const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits

export const formatRGBA = (c: RGBA, format: ColorFormat = "hex"): string | number | number[] => {
  const [r, g, b, a] = c.map((n, i) => (i < 3 ? Math.round(n) : round(n))) as RGBA
  switch (format) {
    case "hexa":
      return `#${hex2(r)}${hex2(g)}${hex2(b)}${hex2(a * 255)}`
    case "rgb":
      return `rgb(${r}, ${g}, ${b})`
    case "rgba":
      return `rgba(${r}, ${g}, ${b}, ${a})`
    case "hsl": {
      const [h, s, l] = rgbToHSL(c)
      const [H, S, L] = [Math.round(h), Math.round(s * 100), Math.round(l * 100)]
      return a < 1 ? `hsla(${H}, ${S}%, ${L}%, ${a})` : `hsl(${H}, ${S}%, ${L}%)`
    }
    case "int":
      return (r << 16) | (g << 8) | b
    case "array":
      return [r, g, b, a]
    default:
      return `#${hex2(r)}${hex2(g)}${hex2(b)}`
  }
}

export const mixRGBA = (a: RGBA, b: RGBA, weight: number): RGBA =>
  a.map((n, i) => n + ((b[i] as number) - n) * weight) as RGBA

export const shiftLightness = (c: RGBA, amount: number): RGBA => {
  const [h, s, l] = rgbToHSL(c)
  return [...hslToRGB(h, s, clamp(l + amount / 100, 0, 1)), c[3]]
}

const format = arg.enum(COLOR_FORMATS).optional()
const out = (c: RGBA, f: string | undefined) => formatRGBA(c, (f ?? "hex") as ColorFormat)

const convert = (name: string, to: ColorFormat) =>
  defineFunction({ name, args: [arg.string()], run: (_ctx, c) => formatRGBA(toRGBA(c, name), to) as string })

export default defineModule({
  name: "color",
  functions: [
    defineFunction({
      name: "$convertColor",
      args: [arg.string(), format],
      run: (_ctx, c, f) => out(toRGBA(c, "$convertColor"), f),
    }),
    defineFunction({
      name: "$parseColor",
      args: [arg.string(), format],
      run: (_ctx, c, f) => out(toRGBA(c, "$parseColor"), f),
    }),
    defineFunction({ name: "$isColor", args: [arg.string()], run: (_ctx, c) => parseRGBA(c) !== undefined }),
    convert("$hexToRgb", "rgb"),
    convert("$hexToRgba", "rgba"),
    convert("$hexToHsl", "hsl"),
    convert("$rgbToHex", "hex"),
    convert("$rgbaToHex", "hexa"),
    convert("$rgbToHsl", "hsl"),
    convert("$hslToHex", "hex"),
    convert("$hslToRgb", "rgb"),
    defineFunction({
      name: "$mixColors",
      args: [arg.string(), arg.string(), arg.number().optional(), format],
      run: (_ctx, a, b, weight, f) => {
        const w = weight ?? 50
        if (w < 0 || w > 100) throw new DefeatError(`$mixColors: weight must be 0 to 100, got ${w}`)
        return out(mixRGBA(toRGBA(a, "$mixColors"), toRGBA(b, "$mixColors"), w / 100), f)
      },
    }),
    defineFunction({
      name: "$lighten",
      args: [arg.string(), arg.number(), format],
      run: (_ctx, c, amount, f) => out(shiftLightness(toRGBA(c, "$lighten"), amount), f),
    }),
    defineFunction({
      name: "$darken",
      args: [arg.string(), arg.number(), format],
      run: (_ctx, c, amount, f) => out(shiftLightness(toRGBA(c, "$darken"), -amount), f),
    }),
    defineFunction({
      name: "$invertColor",
      args: [arg.string(), format],
      run: (_ctx, c, f) => {
        const [r, g, b, a] = toRGBA(c, "$invertColor")
        return out([255 - r, 255 - g, 255 - b, a], f)
      },
    }),
  ],
})
