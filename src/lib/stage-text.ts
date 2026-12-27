import { formatRemaining } from "@/lib/countdown"
import type { MediaItem, Slide, SlideElement } from "@/types"
import type { BroadcastTheme, CountdownState, VerseRenderData } from "@/types/broadcast"

/**
 * What the stage display is sent and the words it shows. The stage window
 * loads this, so nothing here may import a store.
 */

export interface StageNext {
  label: string
  text: string
}

export interface StageData {
  /** Null when nothing comes next, or when Hark can't say what would. */
  next: StageNext | null
  /** What is on screen is the last thing in the plan. */
  planOver: boolean
  message: string
  /** The stage window is up. It can't tell this itself in every webview. */
  shown: boolean
}

export interface LivePayload {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media?: MediaItem | null
  slide?: Slide | null
  countdown?: CountdownState | null
  /** Clear is on: the room sees the background, and the stage keeps the words. */
  cleared?: boolean
  /** The logo is up in place of this, and the stage keeps it. */
  held?: HeldFrame
}

/** An item off the screen, as the frame that had it. */
export type HeldFrame = Pick<Required<LivePayload>, "verse" | "media" | "slide" | "countdown">

export interface StageCurrent {
  label: string
  text: string
  /** What the room sees instead, when it can't see these words. */
  room?: string
}

/** The line that says what comes next. Empty when Hark can't say. */
export function nextLine(stage: Pick<StageData, "next" | "planOver"> | null): string {
  if (stage?.next) return `Next: ${stage.next.label}`
  return stage?.planOver ? "End of plan" : ""
}

const textOf = (segments: { text: string }[]): string => segments.map((s) => s.text).join(" ")

/**
 * The words a frame shows, for the stage and phones. A part of a two-language
 * hymn can hold only the second language.
 */
export function wordsOf(render: Pick<VerseRenderData, "segments" | "secondary">): string {
  const words = textOf(render.segments)
  return words.trim() || !render.secondary ? words : textOf(render.secondary.segments)
}

/** Words a slide shows in one place, with the element that draws them. */
interface SlideWords {
  text: string
  fontSize: number
  el: SlideElement
}

/** The words one element draws: a text box, a filled shape, each cell of a table or a chart's title. */
function drawnBy(el: SlideElement): Omit<SlideWords, "el">[] {
  if (el.type === "text") return [el]
  if (el.type === "shape") return el.text ? [el.text] : []
  if (el.type === "table") return el.cells.flat().flatMap((cell) => (cell ? [cell.text] : []))
  if (el.type === "chart") return el.title ? [{ text: el.title, fontSize: el.font.size }] : []
  return []
}

/** All the words a slide shows, in its own order. The room never draws an element hidden in the Studio. */
export const slideWords = (elements: SlideElement[]): SlideWords[] =>
  elements
    .filter((el) => !el.hidden)
    .flatMap((el) => drawnBy(el).map(({ text, fontSize }) => ({ text, fontSize, el })))
    .filter((w) => w.text.trim() !== "")

/** Only the point of a sermon summary slide, without its title and number, or else every word on it. */
export function mainWords(elements: SlideElement[]): string[] {
  const all = slideWords(elements)
  const points = all.filter((w) => w.el.role === "summaryPoint")
  return (points.length > 0 ? points : all).map((w) => w.text)
}

/** Words from different places on a slide, on one line. */
export const oneLine = (words: string[]): string => words.join("   ")

/** Reduce the live payload to what the presenter needs to read. */
export function currentOf(p: LivePayload | null, now: number): StageCurrent {
  if (p?.held) return { ...shownOf({ ...p, ...p.held }, now), room: "Room: logo" }
  return { ...shownOf(p, now), room: p?.cleared ? "Room: words cleared" : undefined }
}

function shownOf(p: LivePayload | null, now: number): StageCurrent {
  if (!p?.theme) return { label: "", text: "" }
  if (p.slide) return { label: "Slide", text: oneLine(mainWords(p.slide.elements)) }
  if (p.media) return { label: "Media", text: p.media.name }
  if (p.countdown) {
    return {
      label: "Countdown",
      text: `${formatRemaining(p.countdown.endsAtEpochMs - now)}  ${p.countdown.message ?? ""}`.trim(),
    }
  }
  if (p.verse) {
    return {
      label: p.verse.reference,
      text: wordsOf(p.verse),
    }
  }
  return { label: "", text: "" }
}
