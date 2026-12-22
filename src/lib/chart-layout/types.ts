/** What a chart is drawn from, and the marks its layout is made of. */
import type { ChartElement } from "@/types/presentation"

export type ChartInput = Pick<
  ChartElement,
  "kind" | "stacked" | "categories" | "series" | "title" | "legend" | "axes" | "font"
> & { w: number; h: number }

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Segment {
  lo: number
  hi: number
  /** Where a line or the top of a stack ends: the value itself, or the running total when stacked. */
  end: number
}

export interface Scale {
  min: number
  max: number
  step: number
  ticks: number[]
}

export interface ChartText {
  x: number
  y: number
  text: string
  anchor: "start" | "middle" | "end"
  size: number
  weight?: number
  color?: string
}

export type ChartMark =
  | { kind: "rect"; x: number; y: number; w: number; h: number; color: string }
  | { kind: "line"; d: string; color: string; width: number }
  | { kind: "area"; d: string; color: string }
  | { kind: "slice"; d: string; color: string }
  | { kind: "dot"; x: number; y: number; r: number; color: string }

export interface ChartLayout {
  w: number
  h: number
  texts: ChartText[]
  grid: { x1: number; y1: number; x2: number; y2: number }[]
  axes: { x1: number; y1: number; x2: number; y2: number }[]
  marks: ChartMark[]
  dataLabels: ChartText[]
  legend: { x: number; y: number; size: number; color: string; name: string }[]
}
