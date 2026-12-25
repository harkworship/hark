/** Pie and doughnut charts. */
import { pieAngles, round } from "./scale"
import { inkOn, valueLabel } from "./text"
import type { Box, ChartInput, ChartLayout } from "./types"

function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const span = a1 - a0
  const full = span >= Math.PI * 2 - 1e-6
  const end = full ? a0 + Math.PI * 2 - 1e-4 : a1
  const large = end - a0 > Math.PI ? 1 : 0
  const p = (r: number, a: number) =>
    `${round(cx + r * Math.cos(a), 3)} ${round(cy + r * Math.sin(a), 3)}`
  if (r0 <= 0) return `M${cx} ${cy} L${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, end)} Z`
  return `M${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, end)} L${p(r0, end)} A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)} Z`
}

export function layoutPie(el: ChartInput, out: ChartLayout, box: Box, colors: string[]) {
  const series = el.series[0]
  if (!series) return
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const r1 = (Math.min(box.w, box.h) / 2) * 0.92
  const r0 = el.kind === "doughnut" ? r1 * 0.55 : 0
  pieAngles(series.values).forEach((a, i) => {
    if (a.end <= a.start) return
    out.marks.push({ kind: "slice", d: arc(cx, cy, r0, r1, a.start, a.end), color: colors[i]! })
    if (!series.labels) return
    const mid = (a.start + a.end) / 2
    const r = (r0 + r1) / 2
    const at = { x: cx + r * Math.cos(mid), y: cy + r * Math.sin(mid) }
    out.dataLabels.push(valueLabel(el, series.values[i], { ...at, color: inkOn(colors[i]!) }))
  })
}
