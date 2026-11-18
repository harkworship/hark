import { availableMonitors, primaryMonitor, type Monitor } from "@tauri-apps/api/window"
import type { Screen } from "@/lib/screens"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { island } from "./island"
import { notify } from "./notify"
import { outputs } from "./outputs"

/**
 * Notices when the display under an open screen window goes away, such as a
 * projector cable pulled mid-service, and when it comes back.
 *
 * The backend has no event for a display leaving, so while a screen is open
 * this asks for the display list every few seconds. That is one small call,
 * and the island only changes when the answer does.
 */

/** How often to look while a screen is open. */
export const WATCH_MS = 3000

const SCREENS: Screen[] = ["live", "stage"]

interface Watched {
  /** Tells this display apart from the others. */
  key: string
  name: string
  lost: boolean
  lastSent: string | null
}

/** A display's name can be missing, so its place and size stand in. */
function keyOf(m: Monitor): string {
  return m.name ?? `${m.position.x},${m.position.y} ${m.size.width}x${m.size.height}`
}

/** The name the Screens dialog shows for the display. */
function nameOf(m: Monitor, index: number): string {
  return m.name ?? `Display ${index + 1}`
}

/** What is on air, said the way the island's on-air pill says it. */
export function onAirTitle(): string | null {
  const s = useBroadcastStore.getState()
  if (!isOnAir(s)) return null
  if (s.programCountdown) return "Countdown"
  const named = s.program?.reference ?? s.programMedia?.name
  if (named) return named
  const item = useScheduleStore.getState().liveItem
  if (item?.kind === "scripture") return item.reference
  if (item?.kind === "media") return item.media.name
  return item?.title ?? "A slide"
}

function wanted(screen: Screen): number {
  const s = useOutputStore.getState()
  return screen === "live" ? s.monitorIndex : s.stageMonitorIndex
}

function isOpen(screen: Screen): boolean {
  const s = useOutputStore.getState()
  return screen === "live" ? s.outputOpen : s.stageOpen
}

export function startScreenWatch(): () => void {
  const watched: Partial<Record<Screen, Watched>> = {}
  let timer: ReturnType<typeof setInterval> | undefined
  let looking = false
  let stopped = false

  const publish = () => {
    for (const screen of SCREENS) {
      const w = watched[screen]
      if (w?.lost) return island.setScreenLost({ screen, name: w.name, lastSent: w.lastSent })
    }
    island.setScreenLost(null)
  }

  /** Put the window back on the display, wherever it now sits in the list. */
  const back = (screen: Screen, at: number, name: string) => {
    notify.success("Screen is back", { detail: name })
    if (at === wanted(screen)) void outputs.show(screen).catch(() => {})
    // A new index moves the window through `follow` below.
    else if (screen === "live") useOutputStore.getState().setMonitorIndex(at)
    else useOutputStore.getState().setStageMonitorIndex(at)
  }

  const look = async () => {
    if (looking) return
    looking = true
    try {
      const monitors = await availableMonitors()
      if (stopped) return
      for (const screen of SCREENS) {
        const w = watched[screen]
        if (!isOpen(screen)) continue
        if (!w) {
          // Newly shown. The backend puts it on the chosen display, or on the
          // primary one when that index is gone.
          const index = wanted(screen)
          const m = monitors[index] ?? (await primaryMonitor()) ?? monitors[0]
          if (m && isOpen(screen) && !watched[screen]) {
            watched[screen] = { key: keyOf(m), name: nameOf(m, index), lost: false, lastSent: null }
          }
          continue
        }
        const at = monitors.findIndex((m) => keyOf(m) === w.key)
        if (at === -1 && !w.lost) {
          w.lost = true
          w.lastSent = screen === "live" ? onAirTitle() : null
        } else if (at !== -1 && w.lost) {
          w.lost = false
          back(screen, at, w.name)
        }
      }
      publish()
    } catch {
      // No display list this time. The next look tries again.
    } finally {
      looking = false
    }
  }

  /** Look while any screen is open. A screen closed on purpose is not lost. */
  const follow = () => {
    for (const screen of SCREENS) if (!isOpen(screen)) delete watched[screen]
    publish()
    const any = SCREENS.some(isOpen)
    if (any && !timer) {
      timer = setInterval(() => void look(), WATCH_MS)
      void look()
    } else if (!any && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }

  const off = useOutputStore.subscribe((s, prev) => {
    // A new display chosen while a screen is open moves it there, which is
    // how Choose screen fixes a lost one. Then it is watched afresh.
    const moved: Screen[] = []
    if (s.monitorIndex !== prev.monitorIndex && s.outputOpen) moved.push("live")
    if (s.stageMonitorIndex !== prev.stageMonitorIndex && s.stageOpen) moved.push("stage")
    for (const screen of moved) {
      delete watched[screen]
      void outputs.show(screen).catch(() => {})
    }
    if (moved.length > 0 || s.outputOpen !== prev.outputOpen || s.stageOpen !== prev.stageOpen) {
      follow()
    }
  })
  follow()

  return () => {
    stopped = true
    off()
    clearInterval(timer)
    island.setScreenLost(null)
  }
}
