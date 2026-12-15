import { fitPoint } from "./summary-presentation"
import { pointSizeOf, roleElement, type SummaryFill } from "./summary-theme"
import type { SlideMaster } from "@/types"

export type SampleId = "short" | "long" | "first" | "live"

export const SAMPLE_CHIPS: { id: SampleId; label: string }[] = [
  { id: "short", label: "Short point" },
  { id: "long", label: "Long point" },
  { id: "first", label: "First point" },
  { id: "live", label: "Today's summary" },
]

const SHORT = "Grace comes first."
const FIRST = "Love is something we receive before it is something we give."
const LONG =
  "Grace comes before anything we do. It finds us in the middle of our worst weeks and it does not wait for us to tidy up first. " +
  "Paul writes to people who had every reason to doubt it, and he says it again and again so that no one misses it. " +
  "We love because we were loved, and we forgive because we have been forgiven. " +
  "That is why the table is open to everyone, and why nobody has to earn a seat at it before they are welcome. " +
  "So hold your own story loosely this week, and make room for someone else to tell theirs."

const SAMPLE_TITLE = "Loved first"

const BASE = 52

/** One sample as the room would see it: the words of its first part, and how many parts it runs over. */
export function sampleFill(
  master: SlideMaster,
  id: SampleId,
  live?: { text: string; title: string } | null,
): { fill: SummaryFill; parts: number } {
  const point = roleElement(master, "summaryPoint")
  const text =
    id === "short" ? SHORT : id === "long" ? LONG : id === "live" && live ? live.text : FIRST
  const title = id === "live" && live ? live.title : SAMPLE_TITLE
  const parts = fitPoint(text, pointSizeOf(master, BASE), point?.w ?? 1600, point?.h ?? 700)
  const first = parts[0] ?? { text, fontSize: pointSizeOf(master, BASE) }
  return {
    fill: { text: first.text, fontSize: first.fontSize, number: id === "first" ? 1 : 2, title },
    parts: parts.length,
  }
}
