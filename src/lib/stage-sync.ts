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
import { notify } from "@/engine/notify"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { stageKey } from "@/lib/screen-geometry"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { onChapterLoaded } from "@/lib/chapters"
import { onFontsLoaded } from "@/lib/measure-canvas"
import { wordsOf, type StageData, type StageNext } from "@/lib/stage-text"
import type { ScheduleItem, ScheduleSlide } from "@/types"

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

/** Start pushing the stage data whenever the live cursor, the operator
 *  message or a saved deck changes. Runs once in the control window. */
export function initStageSync(): void {
  if (started) return
  started = true

  let last = ""
  /** The operator has been told the stage is behind. */
  let missed = false
  const push = () => {
    const payload: StageData = {
      next: computeNext(),
      message: useStageStore.getState().message,
      shown: useOutputStore.getState().stageOpen,
    }
    const key = JSON.stringify(payload)
    if (key === last) return
    last = key
    void invoke("set_stage_data", { payload }).then(
      () => {
        if (missed && last === key) {
          missed = false
          notify.clear("stage-push")
        }
      },
      () => {
        if (last !== key) return
        // The stage still shows the words before these, so the next change sends them again.
        last = ""
        if (!useOutputStore.getState().stageOpen) return
        missed = true
        notify.error("The stage display didn't update", {
          id: "stage-push",
          detail: "It may still show the old Next line or message.",
          action: { label: "Try again", run: push },
        })
      },
    )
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
  // change the next slide. The stage window rests while it is hidden, so it
  // hears when it opens and closes, and gets anything it missed while closed.
  useOutputStore.subscribe((state, prev) => {
    if (
      state.stageOpen !== prev.stageOpen ||
      stageKey(state.monitor?.size) !== stageKey(prev.monitor?.size)
    )
      push()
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
