export type Value = string | number | boolean | bigint | null | readonly Value[] | { readonly [key: string]: Value }

export function stringify(v: Value | undefined): string {
  switch (typeof v) {
    case "string":
      return v
    case "number":
    case "boolean":
    case "bigint":
      return String(v)
    case "object":
      return v === null ? "" : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))
    default:
      return ""
  }
}

export function truthy(v: Value | undefined): boolean {
  return !(v === false || v === "false" || v === null || v === undefined || v === "" || v === 0)
}

/** The number a text spells (" 1.50", "007", "+5"), or undefined when it is not one */
const numeric = (s: string): number | undefined => {
  if (s.trim() === "") return undefined
  const n = Number(s)
  return Number.isNaN(n) ? undefined : n
}

export function looseEquals(a: Value, b: Value): boolean {
  if (typeof a === typeof b && (typeof a !== "object" || a === null)) return a === b
  // a number literal and the same text read back from a variable are one value: 1.50 == "1.50"
  if (typeof a === "number" && typeof b === "string") return numeric(b) === a
  if (typeof a === "string" && typeof b === "number") return numeric(a) === b
  return stringify(a) === stringify(b)
}
