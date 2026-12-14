import type { Rest } from "@/discord/rest"

/** At most this many items are read through one paginated list, so one call cannot fetch a huge guild forever. */
export const MAX_PAGINATED = 100_000

/**
 * Reads every page of a Discord list that pages by `after` (members, bans, poll voters), in ID order.
 * Stops on a short page, on a page that does not move forward, or after `max` items.
 */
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
    // a server that ignores after would hand back the same page forever
    if (!last || (after !== undefined && idOf(last) === after)) break
    out.push(...page.slice(0, max - out.length))
    if (page.length < pageSize) break
    after = idOf(last)
  }
  return out
}
