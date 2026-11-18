import { create } from "zustand"
import { invoke } from "@tauri-apps/api/core"
import { useScheduleStore } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { slidesForItem } from "@/lib/schedule-slides"

/**
 * Control-window side of the stage display: computes the NEXT slide preview from
 * the schedule's live cursor and carries the operator message, pushing both into
 * the Rust stage store (`set_stage_data`) which broadcasts `stage-data-changed`.
 * The stage window itself never reads the schedule — it just renders this data.
 */

interface StageState {
  /** Operator message shown prominently on the stage display ("" = none). */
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

const textOf = (segments: { text: string }[]): string =>
  segments.map((s) => s.text).join(" ")

/** The slide after the live one — within the live item, else the first slide of
 *  the next schedule item. */
function computeNext(): StageNext | null {
  const s = useScheduleStore.getState()
  if (!s.liveItem) return null
  const bs = useBroadcastStore.getState()
  const theme = bs.themes.find((t) => t.id === bs.scriptureThemeId)

  const slides = slidesForItem(s.liveItem, theme)
  const within = slides[s.liveSlideIndex + 1]
  if (within) return { label: within.label, text: textOf(within.render.segments) }

  const idx = s.items.findIndex((i) => i.id === s.liveItem?.id)
  const neighbor = idx >= 0 ? s.items[idx + 1] : undefined
  if (neighbor) {
    const first = slidesForItem(neighbor, theme)[0]
    if (first) return { label: first.label, text: textOf(first.render.segments) }
  }
  return null
}

let started = false

/** Start pushing `{ next, message }` whenever the live cursor or the operator
 *  message changes. Runs once in the control window. */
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
    if (state.scriptureThemeId !== prev.scriptureThemeId || state.themes !== prev.themes) push()
  })
  push()
}
