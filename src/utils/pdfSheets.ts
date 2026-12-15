/** Group on paper boundaries. Element/page IDs and the deck's numbering never change. */
export function paperSheets(first: number, last: number, count: number) {
  if (![first, last, count].every(Number.isInteger) || first < 1 || last < first || count < 1 || count > 3) return []
  return Array.from({ length: Math.ceil((last - first + 1) / count) }, (_, i) => {
    const start = first + i * count
    return Array.from({ length: Math.min(count, last - start + 1) }, (_, j) => start + j)
  })
}
