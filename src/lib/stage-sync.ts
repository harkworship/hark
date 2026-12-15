import { create } from "zustand"
import { invoke } from "@tauri-apps/api/core"
import {
  currentItem,
  itemSlides,
  liveStepTarget,
  neighborWithSlides,
  liveSteps,
  nextChapterVerse,
  rowOf,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { stageKey } from "@/lib/screen-geometry"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { onChapterLoaded } from "@/lib/chapters"
import { formatRemaining } from "@/lib/countdown"
import { onFontsLoaded } from "@/lib/measure-canvas"
import type { BroadcastTheme, CountdownState, VerseRenderData } from "@/types/broadcast"
import type { MediaItem, ScheduleItem, ScheduleSlide, Slide, TextElement } from "@/types"

/**
 * Control-window side of the stage display. Works out the next slide from the
 * schedule's live cursor and pushes it, with the operator message, into the
 * Rust stage store (`set_stage_data`), which broadcasts `stage-data-changed`.
 * The stage window never reads the schedule. It only renders this data.
 */

interface StageState {
  /** Operator message shown large on the stage display ("" = none). */
  message: string
  setMessage: (message: string) => void
}

export const useStageStore = create<StageState>((set) => ({
  message: "",
  setMessage: (message) => set({ message }),
}))

export interface StageNext {
  label: string
  text: string
}

export interface StageData {
  next: StageNext | null
  message: string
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

/** The slide Next would put on screen, with the item it belongs to and its place in it. */
export interface NextTarget {
  item: ScheduleItem
  index: number
  slide: ScheduleSlide
  /** Whether Next puts it up. Only the booth's Show reaches the next schedule item. */
  reached: boolean
}

/** The slide Next puts up after the live one. That is the next slide in the
 *  live item, worked out the way Next does it, or the first page of a single
 *  verse's next verse, or else the first slide of the next schedule item.
 *  Null while a verse's chapter loads, since Next reads on through it then.
 *  Under a countdown, or once the screen is cleared, Next does nothing, so
 *  only the next schedule item is named. */
export function computeNextTarget(): NextTarget | null {
  const s = useScheduleStore.getState()
  if (!s.liveItem) return null
  if (liveSteps()) {
    const live = currentItem(s.liveItem)
    const slides = itemSlides(s.liveItem)
    const index = liveStepTarget(slides, 1)
    const within = index >= 0 ? slides[index] : undefined
    if (within) return { item: live, index, slide: within, reached: true }

    const verse = nextChapterVerse(s.liveItem)
    if (verse === undefined) return null
    const page = verse && itemSlides(verse)[0]
    if (verse && page) return { item: verse, index: 0, slide: page, reached: true }
  }

  // Next skips a deck with every slide hidden, so the stage does too. A verse
  // stepped to from a row goes on to the row after it.
  const idx = rowOf(s.items, s.liveItem)
  const neighbor = idx >= 0 ? neighborWithSlides(s.items, idx, 1) : null
  const first = neighbor?.slides[0]
  return neighbor && first ? { item: neighbor.item, index: 0, slide: first, reached: false } : null
}

export function computeNext(): StageNext | null {
  const next = computeNextTarget()
  return next ? { label: next.slide.label, text: wordsOf(next.slide.render) } : null
}

let started = false

/** Start pushing `{ next, message }` whenever the live cursor, the operator
 *  message or a saved deck changes. Runs once in the control window. */
export function initStageSync(): void {
  if (started) return
  started = true

  let last = ""
  const push = () => {
    const payload: StageData = {
      next: computeNext(),
      message: useStageStore.getState().message,
    }
    const key = JSON.stringify(payload)
    if (key === last) return
    last = key
    void invoke("set_stage_data", { payload }).catch(() => {})
  }

  useScheduleStore.subscribe(push)
  useStageStore.subscribe(push)
  useBroadcastStore.subscribe((state, prev) => {
    if (
      state.scriptureThemeId !== prev.scriptureThemeId ||
      state.songThemeId !== prev.songThemeId ||
      state.themes !== prev.themes ||
      // Next steps from the words the room has seen, which can lag the cursor
      // after the passage or hymn is split again.
      state.program !== prev.program ||
      state.preBlackProgram !== prev.preBlackProgram
    )
      push()
  })
  // Passages and hymns split for the main screen's shape, so a new shape can
  // change the next slide.
  useOutputStore.subscribe((state, prev) => {
    if (stageKey(state.monitor?.size) !== stageKey(prev.monitor?.size)) push()
  })
  // So do Keep words large and Word size.
  useSettingsStore.subscribe((state, prev) => {
    if (state.keepWordsLarge !== prev.keepWordsLarge || state.wordSize !== prev.wordSize) push()
  })
  // And a font that finishes loading. The push waits for the live cursor to
  // follow the new split first.
  onFontsLoaded(() => queueMicrotask(push))
  // A live verse's Next is the next verse once its chapter loads.
  onChapterLoaded(push)
  // A deck saved in the Studio can change the next slide, or hide every slide
  // of the next deck so Next passes over it. A save of the live deck waits for
  // the deck follow to move the live cursor onto the saved slides. That change
  // pushes, so Next is never worked out from the new deck and the old cursor.
  usePresentationStore.subscribe((state, prev) => {
    if (state.items === prev.items) return
    const live = useScheduleStore.getState().liveItem
    const id = live?.kind === "presentation" ? live.presentationId : null
    const saved = state.items.find((p) => p.id === id)
    if (saved && saved !== prev.items.find((p) => p.id === id)) return
    push()
  })
  push()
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

/** Reduce the live payload to what the presenter needs to read. */
export function currentOf(p: LivePayload | null, now: number): StageCurrent {
  if (!p?.theme) return { label: "", text: "" }
  if (p.slide) {
    const all = p.slide.elements.filter((e): e is TextElement => e.type === "text")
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
