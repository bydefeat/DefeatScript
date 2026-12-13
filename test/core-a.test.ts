import { describe, expect, test } from "bun:test"
import { compile, Registry, run, stdlib } from "@/core"

const registry = new Registry(...stdlib)
const exec = (source: string) => run(compile(source, registry))

describe("array", () => {
  test("text split state", () => {
    expect(exec("$textSplit[a,b,c;,]$splitText[1] $getSplitTextLength $getTextSplitIndex[c] $splitTextJoin[-]")).toBe(
      "b 3 2 a-b-c",
    )
    expect(exec("$advancedTextSplit[a-b_c-d;-;1;_;0]")).toBe("b")
  })

  test("load, pop, shift, splice, unshift", () => {
    expect(
      exec("$arrayLoad[a;,;1,2,3,4]$arrayPop[a] $arrayShift[a] $arraySplice[a;0;1;x] $arrayUnshiftJSON[a;5]$get[a]"),
    ).toBe('4 1 ["2"] [5,"x","3"]')
  })

  test("find family, some, every, reduce", () => {
    const setup = "$let[a;$array[1;2;3;4]]"
    expect(
      exec(`${setup}$arrayFind[a;n;$get[n] > 1] $arrayFindLast[a;n;$get[n] < 4] $arrayFindIndex[a;n;$get[n] > 9]`),
    ).toBe("2 3 -1")
    expect(exec(`${setup}$arraySome[a;n;$get[n] == 3] $arrayEvery[a;n;$get[n] > 1] $arrayEvery[a;n;$get[n] > 0]`)).toBe(
      "true false true",
    )
    expect(exec(`${setup}$arrayReduce[a;acc;n;$return[$sum[$get[acc];$get[n]]];10]`)).toBe("20")
  })

  test("$arrayAdvancedSort and $arrayForEach", () => {
    expect(exec("$let[a;$array[3;1;2]]$arrayAdvancedSort[a;x;y;$return[$sub[$get[y];$get[x]]]]")).toBe("[3,2,1]")
    expect(exec("$let[a;$array[1;2]]$arrayForEach[a;n;$let[s;$get[n]]]$get[s]")).toBe("2")
  })
})

describe("string", () => {
  test("case conversion", () => {
    expect(exec("$toCamelCase[hello world-foo] $toKebabCase[helloWorld] $toSnakeCase[XMLHttp request]")).toBe(
      "helloWorldFoo hello-world xml_http_request",
    )
  })

  test("crop, regex, advanced replace", () => {
    expect(
      exec(
        "$cropText[abcdef;0;3;...] $cropArgs[a b c;1] $replaceRegex[a1b22;[0-9]+;g;#] $advancedReplace[abc;a;x;c;z]",
      ),
    ).toBe("abc... b c a#b# xbz")
    expect(exec("$trimLines[ a \n\n b ] $fromCharCode[72;105] $charCodeAt[A;0]")).toBe("a\nb Hi 65")
  })

  test("$snowflake is unique", () => {
    expect(exec("$snowflake")).not.toBe(exec("$snowflake"))
  })
})

describe("number and math", () => {
  test("number helpers", () => {
    expect(exec("$ordinal[1] $ordinal[12] $ordinal[23] $inRange[5;1;10] $isFloat[1.5] $isInteger[2]")).toBe(
      "1st 12th 23rd true true true",
    )
    expect(
      exec("$separateNumber[1234567;.] $abbreviateNumber[1500] $hexToInt[#ff] $intToHex[255] $average[,;1,2,3]"),
    ).toBe("1.234.567 1.5K 255 0000ff 2")
  })

  test("bigint, base, math expression", () => {
    expect(exec("$bigintSum[9007199254740993;1] $base[ff;2;16] $math[(1+2)*3] [$math[process]]")).toBe(
      "9007199254740994 11111111 9 []",
    )
  })
})

describe("json", () => {
  test("assign, entries, fromEntries", () => {
    expect(exec('$jsonLoad[o;{"a":1}]$jsonAssign[o;;{"b":2}] $jsonEntries[o]')).toBe('{"a":1,"b":2} [["a",1]]')
    expect(exec('$jsonLoad[e;[["k","v"]]]$jsonFromEntries[e]')).toBe('{"k":"v"}')
  })
})

describe("condition and formatting", () => {
  test("$and $or $checkCondition", () => {
    expect(exec("$and[1 == 1;2 > 1] $and[1 == 1;1 > 2] $or[1 > 2;3 == 3] $checkCondition[a != a]")).toBe(
      "true false true false",
    )
  })

  test("validators", () => {
    expect(exec("$isBoolean[true] $isValidHex[#ffffff] $isValidHex[1000000] $isValidLink[https://example.com]")).toBe(
      "true true false true",
    )
  })

  test("markdown escapes", () => {
    expect(exec("$bold[a*b] $italic[x] $spoiler[s] $subtext[t] $hyperlink[x;https://a.b] $codeBlock[c;js]")).toBe(
      "**a\\*b** _x_ ||s|| -# t [x](https://a.b) ```js\nc\n```",
    )
  })
})

test("$math evaluates arithmetic without eval", () => {
  expect(exec("$math[2+3*4] $math[(2+3)*4] $math[2**3**2] $math[-2*-3] $math[7%4] $math[1.5e2/3] $math[3>2]")).toBe(
    "14 20 512 6 3 50 true",
  )
  expect(exec("[$math[1+] $math[alert(1)] $math[(1]]")).toBe("[  ]")
})
