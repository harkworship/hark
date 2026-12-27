import { invoke } from "@tauri-apps/api/core"
import { onChapterLoaded } from "@/lib/chapters"
import { onFontsLoaded } from "@/lib/measure-canvas"
import { stageKey } from "@/lib/screen-geometry"
import { useStageStore } from "@/lib/stage-sync"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useRemoteStore } from "@/stores/remote-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "../island"
import { subscribeProgress } from "../program-progress"
import { watchSermon } from "../remote-sermon"
import { snapshot, videoJumped } from "../remote-snapshot"

/** Whether a snapshot input changed, so a push is worth working out. */
function differs<T extends object>(now: T, before: T, keys: readonly (keyof T)[]): boolean {
  return keys.some((k) => now[k] !== before[k])
}

const BROADCAST_INPUTS = [
  // Phones send it back with an unblank, so a change must reach them.
  "programRev",
  "cover",
  "logoUp",
  "program",
  "programMedia",
  "programSlide",
  "programCountdown",
  "programSource",
  "programKind",
  "preBlackProgram",
  "preBlackMedia",
  "preBlackSlide",
  "preBlackCountdown",
  "preBlackSource",
  "preview",
  "previewMedia",
  "previewSlide",
  "themes",
  "scriptureThemeId",
  "songThemeId",
] as const

const SCHEDULE_INPUTS = [
  "items",
  "cuedItem",
  "cuedIndex",
  "liveItem",
  "liveSlideIndex",
  "liveGap",
] as const

const SETTINGS_INPUTS = [
  "confidenceThreshold",
  "preacherCanShowHeard",
  "preacherCanBlank",
  // Passages and hymns split by these, so they can change the next slide.
  "keepWordsLarge",
  "wordSize",
] as const

/** The heard card the island shows is what the snapshot carries, not its timers. */
const heardCardOf = () => {
  const { heard, page } = island.get()
  return heard[page]
}

/**
 * Send the phones Hark's status. Changes made together go out as one, and
 * a status that says nothing new isn't sent.
 */
export function statusSender(): () => void {
  let last = ""
  let queued = false
  // One write at a time, so an older status can never land after a newer one.
  // Only the newest status waits while a write is out.
  let waiting: ReturnType<typeof snapshot> | null = null
  let sending = false
  const send = async () => {
    sending = true
    while (waiting) {
      const status = waiting
      waiting = null
      // The HTTP server may not be running.
      await invoke("update_remote_status", { status }).catch(() => {})
    }
    sending = false
  }
  return () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      // Nothing reads status while the phone server is off, so don't build it.
      if (!useRemoteStore.getState().servers.running) {
        last = ""
        return
      }
      const next = snapshot()
      const key = JSON.stringify(next)
      if (key === last) return
      last = key
      waiting = next
      if (!sending) void send()
    })
  }
}

/** Call `push` when something the status is built from changes. */
export function watchStatus(push: () => void) {
  let shownCard = heardCardOf()
  return [
    watchSermon(push),
    useBroadcastStore.subscribe((b, prev) => {
      if (differs(b, prev, BROADCAST_INPUTS)) push()
    }),
    subscribeProgress(() => {
      if (videoJumped()) push()
    }),
    useScheduleStore.subscribe((s, prev) => {
      if (differs(s, prev, SCHEDULE_INPUTS)) push()
    }),
    usePresentationStore.subscribe((p, prev) => {
      if (p.items !== prev.items) push()
    }),
    useStageStore.subscribe((s, prev) => {
      if (s.message !== prev.message) push()
    }),
    useOutputStore.subscribe((o, prev) => {
      // The main screen's shape splits passages and hymns, so it can change
      // the next slide.
      if (
        o.outputOpen !== prev.outputOpen ||
        stageKey(o.monitor?.size) !== stageKey(prev.monitor?.size)
      )
        push()
    }),
    onChapterLoaded(push),
    // A font that finishes loading can split a hymn or passage again.
    onFontsLoaded(push),
    island.subscribe(() => {
      const card = heardCardOf()
      if (card !== shownCard) {
        shownCard = card
        push()
      }
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (differs(s, prev, SETTINGS_INPUTS)) push()
    }),
    useRemoteStore.subscribe((s, prev) => {
      if (s.servers.running && !prev.servers.running) push()
    }),
  ]
}
