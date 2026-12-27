import type { TableElement } from "@/types/presentation"

/** A run of rows that must stay together because a cell spans down through them. */
export function rowBlocks(cells: TableElement["cells"]): [number, number][] {
  const end = cells.map((_, r) => r + 1)
  cells.forEach((row, r) =>
    row.forEach((cell) => {
      const n = cell?.span?.rows ?? 1
      if (n > 1) end[r] = Math.max(end[r]!, Math.min(cells.length, r + n))
    }),
  )
  const blocks: [number, number][] = []
  let r = 0
  while (r < cells.length) {
    let to = end[r]!
    for (let k = r; k < to; k++) to = Math.max(to, end[k]!)
    blocks.push([r, to])
    r = to
  }
  return blocks
}

export interface TableChunk {
  /** Rows of the original table, header first when there is one. */
  rows: number[]
  /** Height of those rows, px. */
  height: number
}

/**
 * Splits a table's rows into slides that each fit `room` px tall. The header row (when the table has one) repeats
 * on every chunk. Rows tied together by a spanning cell stay together. A
 * chunk always takes at least one block, even one too tall.
 */
export function chunkRows(
  cells: TableElement["cells"],
  heights: number[],
  headerRows: number,
  room: number,
): TableChunk[] {
  const blocks = rowBlocks(cells).filter(([from]) => from >= headerRows)
  const head = Array.from({ length: headerRows }, (_, i) => i)
  const headH = head.reduce((a, r) => a + heights[r]!, 0)
  const chunks: TableChunk[] = []
  let rows: number[] = []
  let height = headH
  for (const [from, to] of blocks) {
    const idx = Array.from({ length: to - from }, (_, i) => from + i)
    const h = idx.reduce((a, r) => a + heights[r]!, 0)
    if (rows.length > 0 && height + h > room) {
      chunks.push({ rows: [...head, ...rows], height })
      rows = []
      height = headH
    }
    rows.push(...idx)
    height += h
  }
  if (rows.length > 0 || chunks.length === 0) chunks.push({ rows: [...head, ...rows], height })
  return chunks
}

/** The table with only the given rows, and the heights those rows have. */
export function tableRowsOf(el: TableElement, rows: number[], heights: number[]): TableElement {
  return {
    ...el,
    rows: rows.map((r) => heights[r]!),
    cells: rows.map((r) => el.cells[r]!),
    h: rows.reduce((a, r) => a + heights[r]!, 0),
  }
}
