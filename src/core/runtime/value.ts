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

export function looseEquals(a: Value, b: Value): boolean {
  if (typeof a === typeof b && (typeof a !== "object" || a === null)) return a === b
  return stringify(a) === stringify(b)
}
