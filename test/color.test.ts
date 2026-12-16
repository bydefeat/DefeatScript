import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib } from "@/core"
import { parseColor } from "@/discord/views"

const registry = new Registry(...stdlib)
const exec = (source: string) => run(compile(source, registry), {})

describe("color", () => {
  test("reads names, hex, ints, rgb() and hsl()", () => {
    expect(exec("$convertColor[Blurple]")).toBe("#5865f2")
    expect(exec("$convertColor[#56f;rgb]")).toBe("rgb(85, 102, 255)")
    expect(exec("$convertColor[0x5865f2;int]")).toBe("5793266")
    expect(exec("$convertColor[5793266]")).toBe("#5865f2")
    expect(exec("$convertColor[rgb(88 101 242 / 50%);hexa]")).toBe("#5865f280")
    expect(exec("$convertColor[hsla(0deg 100% 50% / 1)]")).toBe("#ff0000")
    expect(exec("$convertColor[#5865f280;rgba]")).toBe("rgba(88, 101, 242, 0.502)")
    expect(exec("$isColor[nope]")).toBe("false")
    expect(exec("$isColor[16777216]")).toBe("false")
    expect(() => exec("$convertColor[nope]")).toThrow("not a colour")
  })

  test("hex, rgb and hsl round trip", () => {
    expect(exec("$hexToRgb[#ff8000]")).toBe("rgb(255, 128, 0)")
    expect(exec("$rgbToHex[rgb(255, 128, 0)]")).toBe("#ff8000")
    expect(exec("$hexToHsl[#ff8000]")).toBe("hsl(30, 100%, 50%)")
    expect(exec("$hslToHex[hsl(30, 100%, 50%)]")).toBe("#ff8000")
    expect(exec("$rgbToHsl[rgb(0, 0, 0)]")).toBe("hsl(0, 0%, 0%)")
    expect(exec("$hslToRgb[hsl(120, 100%, 25%)]")).toBe("rgb(0, 128, 0)")
  })

  test("mix, lighten, darken, invert", () => {
    expect(exec("$mixColors[#000000;#ffffff]")).toBe("#808080")
    expect(exec("$mixColors[#000000;#ffffff;25]")).toBe("#404040")
    expect(exec("$mixColors[red;blue;0]")).toBe("#ed4245")
    expect(() => exec("$mixColors[red;blue;101]")).toThrow("weight")
    expect(exec("$lighten[hsl(0, 100%, 40%);10;hsl]")).toBe("hsl(0, 100%, 50%)")
    expect(exec("$darken[#ffffff;100]")).toBe("#000000")
    expect(exec("$lighten[#000000;200]")).toBe("#ffffff")
    expect(exec("$invertColor[#ff8000]")).toBe("#007fff")
  })

  test("embeds and roles take every format", () => {
    expect(parseColor("Blurple")).toBe(0x5865f2)
    expect(parseColor("rgb(255, 0, 0)")).toBe(0xff0000)
    expect(parseColor("#abc")).toBe(0xaabbcc)
    expect(parseColor("16777215")).toBe(0xffffff)
    expect(parseColor("1234")).toBe(1234)
    expect(parseColor("#1234")).toBe(0x112233)
    expect(parseColor("nope")).toBeUndefined()
  })
})
