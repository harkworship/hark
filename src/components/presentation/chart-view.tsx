import { useMemo } from "react"
import type { ChartElement } from "@/types/presentation"
import { fontStack } from "@/lib/font-stack"
import { layoutChart } from "@/lib/chart-layout"

const GRID = "rgba(128,128,128,0.35)"

/** A chart drawn as plain SVG from the values stored in the deck. The geometry comes from `layoutChart`. */
export function ChartView({ el }: { el: ChartElement }) {
  const layout = useMemo(
    () => layoutChart(el),
    // Only what the layout reads: the box and the chart's own data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      el.w,
      el.h,
      el.kind,
      el.stacked,
      el.categories,
      el.series,
      el.title,
      el.legend,
      el.axes,
      el.font,
    ],
  )
  const { font } = el
  const text = (
    t: {
      x: number
      y: number
      text: string
      anchor: "start" | "middle" | "end"
      size: number
      weight?: number
      color?: string
    },
    key: string,
  ) => (
    <text
      key={key}
      x={t.x}
      y={t.y}
      textAnchor={t.anchor}
      dominantBaseline="central"
      fontSize={t.size}
      fontWeight={t.weight}
      fill={t.color ?? font.color}
    >
      {t.text}
    </text>
  )
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${Math.max(1, layout.w)} ${Math.max(1, layout.h)}`}
      preserveAspectRatio="none"
      style={{ display: "block", overflow: "hidden", fontFamily: fontStack(font.family) }}
    >
      {layout.grid.map((g, i) => (
        <line key={`g${i}`} {...g} stroke={GRID} strokeWidth={1} />
      ))}
      {layout.marks.map((m, i) => {
        switch (m.kind) {
          case "rect":
            return <rect key={i} x={m.x} y={m.y} width={m.w} height={m.h} fill={m.color} />
          case "line":
            return (
              <path
                key={i}
                d={m.d}
                fill="none"
                stroke={m.color}
                strokeWidth={m.width}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )
          case "area":
            return <path key={i} d={m.d} fill={m.color} fillOpacity={0.85} />
          case "slice":
            return <path key={i} d={m.d} fill={m.color} stroke="#ffffff" strokeWidth={1.5} />
          case "dot":
            return <circle key={i} cx={m.x} cy={m.y} r={m.r} fill={m.color} />
        }
      })}
      {layout.axes.map((a, i) => (
        <line key={`a${i}`} {...a} stroke={font.color} strokeOpacity={0.6} strokeWidth={1.5} />
      ))}
      {layout.texts.map((t, i) => text(t, `t${i}`))}
      {layout.dataLabels.map((t, i) => text(t, `d${i}`))}
      {layout.legend.map((l, i) => (
        <g key={`l${i}`}>
          <rect
            x={l.x}
            y={l.y - l.size * 0.4}
            width={l.size * 0.8}
            height={l.size * 0.8}
            fill={l.color}
          />
          {text(
            { x: l.x + l.size * 1.2, y: l.y, text: l.name, anchor: "start", size: l.size },
            `lt${i}`,
          )}
        </g>
      ))}
    </svg>
  )
}
