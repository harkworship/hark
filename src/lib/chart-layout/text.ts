/** Chart words and colours: number formats, estimated widths, and which colour goes where. */
import { round } from "./scale"
import type { ChartInput, ChartText } from "./types"

export const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"]

const FORMAT = /^(.*?)([#0,]+(?:\.[0#]+)?)(%?)(.*)$/

const literal = (s: string) => s.replace(/["\\_*]/g, "")

/** Formats a value with a spreadsheet number format. Handles percent, thousands separators, decimals and a prefix or suffix. */
export function formatValue(v: number, format?: string): string {
  const code = format?.split(";")[0]
  const m = code && code !== "General" ? FORMAT.exec(code) : null
  if (!m) return String(round(v, 10))
  const [, prefix, digits, percent, suffix] = m
  const scaled = percent ? v * 100 : v
  // toFixed throws past 100 places; nobody reads more than a few.
  const places = Math.min(20, digits!.split(".")[1]?.length ?? 0)
  const fixed = Math.abs(scaled).toFixed(places)
  const [whole, frac] = fixed.split(".")
  const body = digits!.includes(",") ? whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole
  const sign = scaled < 0 && Number(fixed) !== 0 ? "-" : ""
  return `${sign}${literal(prefix!)}${body}${frac ? `.${frac}` : ""}${percent}${literal(suffix!)}`
}

/** About how wide the text is. There is no DOM here to measure it with. */
export const textWidth = (text: string, size: number) => text.length * size * 0.55

const isLight = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return false
  const n = parseInt(m[1]!, 16)
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return lum > 150
}

/** One colour per slice. The first is the series colour, the rest come from the Office palette. */
export function sliceColors(base: string, count: number): string[] {
  const rest = PALETTE.filter((c) => c.toLowerCase() !== base.toLowerCase())
  return Array.from({ length: count }, (_, i) => (i === 0 ? base : rest[(i - 1) % rest.length]!))
}

/** Black or white, whichever reads on `color`. */
export const inkOn = (color: string): string => (isLight(color) ? "#000000" : "#ffffff")

/** The widest of these, 0 when there are none. */
export const widest = (texts: string[], size: number): number =>
  Math.max(...texts.map((t) => textWidth(t, size)), 0)

/** A value drawn on or beside its mark. */
export function valueLabel(
  el: ChartInput,
  value: number | null | undefined,
  at: Pick<ChartText, "x" | "y"> & Partial<Pick<ChartText, "anchor" | "color">>,
): ChartText {
  return {
    anchor: "middle",
    ...at,
    text: formatValue(value ?? 0, el.axes?.format),
    size: el.font.size,
  }
}
