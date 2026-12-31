/** Runs [f] over [items], at most [width] at a time, and gives the results in the order of the items. */
export async function pool<T, R>(items: readonly T[], width: number, f: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lane = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await f(items[i], i)
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane))
  return results
}
