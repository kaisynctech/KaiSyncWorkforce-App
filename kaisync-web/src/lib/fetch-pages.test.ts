import { describe, expect, it } from 'vitest'
import { fetchAllPages } from './fetch-pages'

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i }))
function source(n: number, extraAfterCount = 0) {
  const data = rows(n + extraAfterCount)
  const calls: number[] = []
  return {
    calls,
    count: () => Promise.resolve({ count: n, error: null }),
    page: (a: number, b: number) => { calls.push(a); return Promise.resolve({ data: data.slice(a, b + 1), error: null }) },
  }
}

describe('fetchAllPages', () => {
  it('reads every row in order, several pages at a time', async () => {
    const s = source(2500)
    const got = await fetchAllPages<{ i: number }>(s.count, s.page, { size: 1000, parallel: 2 })
    expect(got.map(r => r.i)).toEqual(rows(2500).map(r => r.i))
  })
  it('an exact number of pages, and rows added after counting, are still read', async () => {
    const s = source(2000, 5)
    const got = await fetchAllPages<{ i: number }>(s.count, s.page, { size: 1000 })
    expect(got).toHaveLength(2005)
  })
  it('no rows', async () => {
    const s = source(0)
    expect(await fetchAllPages(s.count, s.page)).toEqual([])
  })
  it('a failed page stops with its message', async () => {
    await expect(fetchAllPages(() => Promise.resolve({ count: 1500, error: null }),
      (a) => Promise.resolve(a === 1000 ? { data: null, error: { message: 'boom' } } : { data: rows(1000), error: null }))).rejects.toThrow('boom')
  })
})
