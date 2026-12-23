import { describe, expect, it } from "vitest"
import { formatValue, layoutChart, niceScale, pieAngles, stackSeries } from "./chart-layout"
import type { ChartInput } from "./chart-layout"

const font = { family: "Calibri", size: 18, color: "#000000" }
const base: ChartInput = {
  kind: "column",
  categories: ["A", "B", "C"],
  series: [
    { name: "One", values: [10, 20, 30], color: "#4472C4" },
    { name: "Two", values: [5, 15, 25], color: "#ED7D31" },
  ],
  font,
  w: 800,
  h: 500,
}

describe("niceScale", () => {
  it("rounds a free range out to whole steps", () => {
    const s = niceScale(0, 87)
    expect(s.min).toBe(0)
    expect(s.max).toBe(100)
    expect(s.ticks).toEqual([0, 20, 40, 60, 80, 100])
  })

  it("keeps a fixed minimum and maximum", () => {
    const s = niceScale(3, 97, { fixedMin: 0, fixedMax: 120 })
    expect(s.min).toBe(0)
    expect(s.max).toBe(120)
    expect(s.ticks[0]).toBe(0)
    expect(s.ticks.at(-1)).toBeLessThanOrEqual(120)
  })

  it("handles a single value and negative data", () => {
    const flat = niceScale(5, 5)
    expect(flat.min).toBeLessThan(flat.max)
    const neg = niceScale(-30, 40)
    expect(neg.ticks).toContain(0)
    expect(neg.min).toBeLessThanOrEqual(-30)
    expect(neg.max).toBeGreaterThanOrEqual(40)
  })

  it("scales a fraction axis without float noise", () => {
    expect(niceScale(0, 1).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
  })
})

describe("stackSeries", () => {
  it("leaves unstacked values at zero", () => {
    const [a] = stackSeries([[3, -2]], "none")
    expect(a[0]).toEqual({ lo: 0, hi: 3, end: 3 })
    expect(a[1]).toEqual({ lo: -2, hi: 0, end: -2 })
  })

  it("adds series up per category and sends negatives down on their own", () => {
    const [a, b, c] = stackSeries(
      [
        [1, 2],
        [2, -1],
        [3, 4],
      ],
      "stacked",
    )
    expect(a[0]).toEqual({ lo: 0, hi: 1, end: 1 })
    expect(b[0]).toEqual({ lo: 1, hi: 3, end: 3 })
    expect(c[0]).toEqual({ lo: 3, hi: 6, end: 6 })
    expect(b[1]).toEqual({ lo: -1, hi: 0, end: -1 })
    expect(c[1]).toEqual({ lo: 2, hi: 6, end: 6 })
  })

  it("makes every percent stack span 0 to 1 and skips missing values", () => {
    const rows = stackSeries(
      [
        [1, null],
        [3, 2],
      ],
      "percent",
    )
    expect(rows[1][0]).toEqual({ lo: 0.25, hi: 1, end: 1 })
    expect(rows[0][1]).toBeNull()
    expect(rows[1][1]).toEqual({ lo: 0, hi: 1, end: 1 })
  })
})

describe("pieAngles", () => {
  it("starts at the top and goes round once", () => {
    const a = pieAngles([1, 1, 2])
    expect(a[0].start).toBeCloseTo(-Math.PI / 2)
    expect(a[0].end - a[0].start).toBeCloseTo(Math.PI / 2)
    expect(a[2].end).toBeCloseTo(-Math.PI / 2 + Math.PI * 2)
    expect(a[1].end).toBeCloseTo(a[2].start)
  })

  it("gives empty and negative values no slice", () => {
    const a = pieAngles([0, null, -3, 4])
    expect(a[0].end).toBe(a[0].start)
    expect(a[2].end).toBe(a[2].start)
    expect(a[3].end - a[3].start).toBeCloseTo(Math.PI * 2)
    expect(pieAngles([0, 0]).every((s) => s.end === s.start)).toBe(true)
  })
})

describe("formatValue", () => {
  it("formats percent, thousands and decimals", () => {
    expect(formatValue(0.256, "0%")).toBe("26%")
    expect(formatValue(0.256, "0.0%")).toBe("25.6%")
    expect(formatValue(1234567, "#,##0")).toBe("1,234,567")
    expect(formatValue(3.14159, "0.00")).toBe("3.14")
    expect(formatValue(-1500, "#,##0")).toBe("-1,500")
  })

  it("prints plain numbers for General or no format", () => {
    expect(formatValue(12.5)).toBe("12.5")
    expect(formatValue(7, "General")).toBe("7")
    expect(formatValue(0.1 + 0.2)).toBe("0.3")
  })
})

describe("layoutChart", () => {
  it("draws one bar per value, tallest for the largest", () => {
    const l = layoutChart(base)
    const bars = l.marks.filter((m) => m.kind === "rect")
    expect(bars).toHaveLength(6)
    const heights = bars.map((b) => (b.kind === "rect" ? b.h : 0))
    expect(heights[4]).toBeGreaterThan(heights[0])
  })

  it("respects the fixed axis bounds in the tick labels", () => {
    const l = layoutChart({ ...base, axes: { valueMin: 0, valueMax: 200 } })
    expect(l.texts.some((t) => t.text === "200")).toBe(true)
    expect(l.texts.some((t) => t.text === "40")).toBe(false)
  })

  it("stacks columns into one bar per category and labels percent axes", () => {
    const l = layoutChart({ ...base, stacked: "percent" })
    expect(l.marks.filter((m) => m.kind === "rect")).toHaveLength(6)
    expect(l.texts.some((t) => t.text === "100%")).toBe(true)
  })

  it("lays pie and doughnut out as slices with a legend that names the categories", () => {
    const pie = layoutChart({
      ...base,
      kind: "pie",
      legend: "right",
      series: [{ name: "S", values: [1, 2, 3], color: "#4472C4", labels: true }],
    })
    expect(pie.marks.filter((m) => m.kind === "slice")).toHaveLength(3)
    expect(pie.legend.map((l) => l.name)).toEqual(["A", "B", "C"])
    expect(pie.dataLabels).toHaveLength(3)
    const ring = layoutChart({ ...base, kind: "doughnut" })
    expect(ring.marks.filter((m) => m.kind === "slice").length).toBeGreaterThan(0)
  })

  it("draws a slice in its own colour when it has one, and names it so in the legend", () => {
    const ring = layoutChart({
      ...base,
      kind: "doughnut",
      legend: "right",
      series: [
        {
          name: "S",
          values: [1, 2, 3],
          color: "#4472C4",
          labels: true,
          pointColors: ["#ffffff", null, "#112233"],
        },
      ],
    })
    const colors = ["#ffffff", "#ED7D31", "#112233"]
    expect(ring.marks.map((m) => m.color)).toEqual(colors)
    expect(ring.legend.map((l) => l.color)).toEqual(colors)
    expect(ring.dataLabels.map((l) => l.color)).toEqual(["#000000", "#ffffff", "#ffffff"])
  })

  it("draws a bar in its own colour when it has one", () => {
    const series = [
      {
        name: "S",
        values: [1, 2, 3],
        color: "#111111",
        labels: true,
        pointColors: [null, "#ffffff"],
      },
    ]
    for (const kind of ["bar", "column"] as const) {
      const l = layoutChart({ ...base, kind, series, stacked: "stacked" })
      expect(l.marks.map((m) => m.color)).toEqual(["#111111", "#ffffff", "#111111"])
      expect(l.dataLabels.map((t) => t.color)).toEqual(["#ffffff", "#000000", "#ffffff"])
    }
  })

  it("draws a line per series and skips gaps", () => {
    const l = layoutChart({
      ...base,
      kind: "line",
      series: [{ name: "S", values: [1, null, 3], color: "#4472C4" }],
    })
    const line = l.marks.find((m) => m.kind === "line")
    expect(line?.kind === "line" && line.d.split("M").length - 1).toBe(2)
    expect(l.marks.filter((m) => m.kind === "dot")).toHaveLength(2)
  })

  it("reserves room for the title and the legend", () => {
    const plain = layoutChart(base)
    const full = layoutChart({ ...base, title: "Giving", legend: "bottom" })
    const top = (l: typeof plain) => Math.min(...l.grid.map((g) => g.y1))
    expect(top(full)).toBeGreaterThan(top(plain))
    expect(full.legend).toHaveLength(2)
    expect(full.texts.some((t) => t.text === "Giving")).toBe(true)
  })

  it("plots scatter points from their x values", () => {
    const l = layoutChart({
      ...base,
      kind: "scatter",
      series: [{ name: "S", values: [1, 4], x: [10, 20], color: "#4472C4" }],
    })
    const dots = l.marks.filter((m) => m.kind === "dot")
    expect(dots).toHaveLength(2)
    expect(dots[1].kind === "dot" && dots[0].kind === "dot" && dots[1].x > dots[0].x).toBe(true)
  })
})

describe("odd chart files", () => {
  it("caps a format with too many decimal places instead of throwing", () => {
    expect(formatValue(1.5, "0." + "0".repeat(105))).toBe("1." + "5" + "0".repeat(19))
  })

  it("keeps an axis whose fixed bounds are equal or reversed drawable", () => {
    for (const axes of [
      { valueMin: 5, valueMax: 5 },
      { valueMin: 50, valueMax: 0 },
    ]) {
      const s = niceScale(0, 30, { fixedMin: axes.valueMin, fixedMax: axes.valueMax })
      expect(s.max).toBeGreaterThan(s.min)
      const l = layoutChart({ ...base, axes })
      for (const m of l.marks) {
        if (m.kind === "rect") expect([m.x, m.y, m.w, m.h].every(Number.isFinite)).toBe(true)
      }
    }
  })

  it("colours every pie slice when there are fewer categories than values", () => {
    const pie = layoutChart({
      ...base,
      kind: "pie",
      categories: ["A", "B"],
      series: [{ name: "S", values: [1, 2, 3], color: "#4472C4" }],
    })
    const slices = pie.marks.filter((m) => m.kind === "slice")
    expect(slices).toHaveLength(3)
    for (const s of slices) if (s.kind === "slice") expect(s.color).toMatch(/^#/)
  })
})
