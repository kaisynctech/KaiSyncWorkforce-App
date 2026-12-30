/**
 * Every row of a large query. The server sends at most 1,000 rows per request, so a busy month of clock records
 * (14,000+ for 300 people) is read in pages; the pages are read a few at a time instead of one after another.
 */

type Page = { data: unknown; error: { message: string } | null }

export async function fetchAllPages<T>(
  countQuery: () => PromiseLike<{ count: number | null; error: { message: string } | null }>,
  page: (from: number, to: number) => PromiseLike<Page>,
  opts?: { size?: number; parallel?: number },
): Promise<T[]> {
  const size = opts?.size ?? 1000
  const parallel = Math.max(1, opts?.parallel ?? 5)
  const { count, error } = await countQuery()
  if (error) throw new Error(error.message)
  const total = count ?? 0
  const starts: number[] = []
  for (let a = 0; a < total; a += size) starts.push(a)
  const pages: T[][] = new Array(starts.length)
  for (let i = 0; i < starts.length; i += parallel) {
    const batch = starts.slice(i, i + parallel)
    const got = await Promise.all(batch.map(a => page(a, a + size - 1)))
    got.forEach((g, j) => {
      if (g.error) throw new Error(g.error.message)
      pages[i + j] = (g.data ?? []) as T[]
    })
  }
  const out = pages.flat()
  // Rows added while reading: read on from where the count ended, one page at a time.
  for (let a = starts.length * size; ; a += size) {
    if (out.length < a) break
    const g = await page(a, a + size - 1)
    if (g.error) throw new Error(g.error.message)
    const rows = (g.data ?? []) as T[]
    out.push(...rows)
    if (rows.length < size) break
  }
  return out
}
