import type { CSSProperties } from "react"
import type { TableCell, TableElement, TableLine } from "@/types/presentation"
import { DEFAULT_INSET } from "@/types/presentation"
import { dashArray } from "@/lib/shape-path"
import { TextBlock } from "./text-body"

const BORDER_STYLE: Record<string, string> = {
  dash: "dashed",
  longDash: "dashed",
  dot: "dotted",
  dashDot: "dashed",
}

/** One border, centred on the cell edge the way PowerPoint draws it, so two cells sharing an edge draw the same line. */
function Edge({ side, line }: { side: "t" | "r" | "b" | "l"; line: TableLine }) {
  if (line.width <= 0) return null
  const style = dashArray(line.dash, line.width)
    ? (BORDER_STYLE[line.dash ?? ""] ?? "solid")
    : "solid"
  const half = line.width / 2
  const base: CSSProperties = { position: "absolute", pointerEvents: "none" }
  const border = `${line.width}px ${style} ${line.color}`
  const css: CSSProperties =
    side === "t"
      ? { ...base, left: -half, right: -half, top: -half, borderTop: border }
      : side === "b"
        ? { ...base, left: -half, right: -half, bottom: -half, borderTop: border }
        : side === "l"
          ? { ...base, top: -half, bottom: -half, left: -half, borderLeft: border }
          : { ...base, top: -half, bottom: -half, right: -half, borderLeft: border }
  return <div data-edge={side} style={css} />
}

function Cell({ cell, row, col }: { cell: TableCell; row: number; col: number }) {
  const spanC = cell.span?.cols ?? 1
  const spanR = cell.span?.rows ?? 1
  const b = cell.borders
  return (
    <div
      data-cell=""
      style={{
        gridColumn: `${col + 1} / span ${spanC}`,
        gridRow: `${row + 1} / span ${spanR}`,
        position: "relative",
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        background: cell.fill,
      }}
    >
      <TextBlock body={cell.text} fallbackInset={DEFAULT_INSET} fill={false} />
      {b?.t && <Edge side="t" line={b.t} />}
      {b?.r && <Edge side="r" line={b.r} />}
      {b?.b && <Edge side="b" line={b.b} />}
      {b?.l && <Edge side="l" line={b.l} />}
    </div>
  )
}

/**
 * A table as a CSS grid. Rows are at least their share of the box height and
 * grow when a cell's text needs more, which pushes the rows below down. Shares
 * rather than stored heights let any resize, by mouse, key or the size boxes,
 * stretch the rows. Covered cells are null and skipped, and the spanning cell
 * takes their grid area.
 */
export function TableView({ el }: { el: TableElement }) {
  const total = el.rows.reduce((a, b) => a + b, 0)
  const rowScale = total > 0 ? el.h / total : 1
  return (
    <div
      style={{
        display: "grid",
        width: "100%",
        // fr units keep the columns in proportion when the Studio resizes the box.
        gridTemplateColumns: el.cols.map((c) => `${c}fr`).join(" "),
        gridTemplateRows: el.rows.map((r) => `minmax(${r * rowScale}px, auto)`).join(" "),
      }}
    >
      {el.cells.flatMap((row, r) =>
        row.map((cell, c) =>
          cell ? <Cell key={`${r}-${c}`} cell={cell} row={r} col={c} /> : null,
        ),
      )}
    </div>
  )
}
