/** The legend: in rows above or below the chart, or in a column beside it. */
import { textWidth } from "./text"
import type { Box, ChartInput, ChartLayout } from "./types"

interface LegendItem {
  name: string
  color: string
}

const swatchW = (size: number) => size * 0.8 + size * 0.4
const itemW = (it: LegendItem, size: number) =>
  swatchW(size) + textWidth(it.name, size) + size * 1.2

/** The items in as many rows as it takes to fit `width`. */
function legendRows(items: LegendItem[], width: number, size: number): LegendItem[][] {
  const rows: LegendItem[][] = [[]]
  let used = 0
  for (const item of items) {
    const iw = itemW(item, size)
    if (used + iw > width && rows[rows.length - 1]!.length > 0) {
      rows.push([])
      used = 0
    }
    rows[rows.length - 1]!.push(item)
    used += iw
  }
  return rows
}

function legendAcross(
  items: LegendItem[],
  onTop: boolean,
  size: number,
  out: ChartLayout,
  box: Box,
) {
  const rowH = size * 1.6
  const rows = legendRows(items, box.w, size)
  const top = onTop ? box.y : box.y + box.h - rows.length * rowH
  rows.forEach((row, ri) => {
    const rowW = row.reduce((s, it) => s + itemW(it, size), 0) - size * 1.2
    let x = box.x + (box.w - rowW) / 2
    for (const it of row) {
      out.legend.push({ x, y: top + ri * rowH + rowH / 2, size, color: it.color, name: it.name })
      x += itemW(it, size)
    }
  })
  if (onTop) box.y += rows.length * rowH
  box.h -= rows.length * rowH
}

function legendBeside(
  items: LegendItem[],
  onLeft: boolean,
  size: number,
  out: ChartLayout,
  box: Box,
) {
  const rowH = size * 1.6
  const colW = Math.max(...items.map((it) => itemW(it, size))) - size * 0.6
  const top = box.y + (box.h - items.length * rowH) / 2
  const x = onLeft ? box.x : box.x + box.w - colW
  items.forEach((it, i) =>
    out.legend.push({ x, y: top + i * rowH + rowH / 2, size, color: it.color, name: it.name }),
  )
  if (onLeft) box.x += colW
  box.w -= colW
}

/** Draw the legend and take its space out of `box`. */
export function layoutLegend(el: ChartInput, items: LegendItem[], out: ChartLayout, box: Box) {
  const placement = el.legend ?? "none"
  if (placement === "none" || items.length === 0) return
  if (placement === "top" || placement === "bottom")
    legendAcross(items, placement === "top", el.font.size, out, box)
  else legendBeside(items, placement === "left", el.font.size, out, box)
}
