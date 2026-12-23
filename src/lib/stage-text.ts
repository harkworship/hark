import { formatRemaining } from "@/lib/countdown"
import type { MediaItem, Slide, SlideElement, TextElement } from "@/types"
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
}

export interface StageCurrent {
  label: string
  text: string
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

/** The text boxes a slide shows. The room never draws one hidden in the Studio. */
export const shownText = (elements: SlideElement[]): TextElement[] =>
  elements.filter((e): e is TextElement => e.type === "text" && !e.hidden)

/** Reduce the live payload to what the presenter needs to read. */
export function currentOf(p: LivePayload | null, now: number): StageCurrent {
  if (!p?.theme) return { label: "", text: "" }
  if (p.slide) {
    const all = shownText(p.slide.elements)
    const points = all.filter((e) => e.role === "summaryPoint")
    const texts = (points.length > 0 ? points : all).map((e) => e.text).filter(Boolean)
    return { label: "Slide", text: texts.join("   ") }
  }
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
