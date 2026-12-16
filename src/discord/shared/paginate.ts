import type { Rest } from "@/discord/rest"

export const MAX_PAGINATED = 100_000

export async function paginate<T>(
  rest: Rest,
  path: string,
  pageSize: number,
  idOf: (item: T) => string,
  pick: (page: unknown) => T[] = (page) => page as T[],
  max = MAX_PAGINATED,
): Promise<T[]> {
  const out: T[] = []
  let after: string | undefined
  const sep = path.includes("?") ? "&" : "?"
  while (out.length < max) {
    const query = `limit=${pageSize}${after ? `&after=${after}` : ""}`
    const page = pick(await rest.request<unknown>("GET", `${path}${sep}${query}`))
    const last = page.at(-1)
    if (!last || (after !== undefined && idOf(last) === after)) break
    out.push(...page.slice(0, max - out.length))
    if (page.length < pageSize) break
    after = idOf(last)
  }
  return out
}
