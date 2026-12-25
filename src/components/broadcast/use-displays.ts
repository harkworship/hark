import { useCallback, useRef, useState } from "react"
import { outputs } from "@/engine"
import { island, useIsland } from "@/engine/island"
import { displayKey, matchDisplay, pickScreen } from "@/engine/screen-watch"
import { availableMonitors, currentMonitor, type Monitor } from "@tauri-apps/api/window"
import type { Display, Screen } from "@/lib/screens"
import { useOutputStore } from "@/stores/output-store"
import { displayLabel, loadDisplayLabels } from "@/lib/display-labels"

/**
 * The displays plugged in, and which one the main and stage screens go to.
 * The list loads once `attach` is on an element, and keeps in step after.
 */
export function useDisplays() {
  const [monitors, setMonitors] = useState<Monitor[]>([])
  // The display Hark's own window is on.
  const [desk, setDesk] = useState<string | null>(null)
  // Until the first look is back, an empty list says nothing.
  const [looking, setLooking] = useState(true)
  // The last look failed, which is not the same as no display being there.
  const [unread, setUnread] = useState(false)
  // The Program panel shares this, so both agree on the monitor and open state.
  const monitorIndex = useOutputStore((s) => s.monitorIndex)
  const stageMonitorIndex = useOutputStore((s) => s.stageMonitorIndex)
  const monitor = useOutputStore((s) => s.monitor)
  const stageMonitor = useOutputStore((s) => s.stageMonitor)
  // A lost display shows as not found, not as the display that took its
  // place in the list, so picking any display moves the screen there.
  const lost = useIsland((s) => s.screenLost)
  const live = lost?.screens.find((l) => l.screen === "live")
  const stage = lost?.screens.find((l) => l.screen === "stage")
  const liveLost = live?.name ?? null
  const stageLost = stage?.name ?? null

  const scan = useRef(0)
  const fetchMonitors = useCallback(async () => {
    const request = ++scan.current
    let list: Monitor[] | null = null
    let here: Monitor | null = null
    try {
      ;[list, here] = await Promise.all([
        availableMonitors(),
        currentMonitor().catch(() => null),
        loadDisplayLabels(),
      ])
    } catch (e) {
      console.error("[screens] the displays were not read", e)
    }
    if (request !== scan.current) return
    setMonitors(list ?? [])
    setDesk(here && displayKey(here))
    setUnread(list === null)
    setLooking(false)
  }, [])
  const lookAgain = useCallback(() => {
    void fetchMonitors()
    outputs.refresh()
  }, [fetchMonitors])

  /**
   * Match the saved display as Show does. Older settings only have an index.
   * Never let a new display take the place of a lost one.
   */
  const displayAt = (display: Display | null, index: number, lostName: string | null) => {
    const m = monitors[display ? matchDisplay(monitors, display) : index]
    return lostName ? undefined : m
  }
  /** The name to show as not found: the island's lost one, or a choice that left. */
  const missing = (display: Display | null, lostName: string | null) =>
    lostName ??
    (display && monitors.length > 0 && matchDisplay(monitors, display) === -1
      ? displayLabel(display.name, "Chosen display")
      : null)

  // The watch keeps a moved display's new place, and the list it was found in
  // is newer than this one. A lost display that comes back is in the watch's
  // list but not in this one. Read the list again so both agree.
  const followChoice = useCallback(() => {
    const offChoice = useOutputStore.subscribe((s, prev) => {
      if (
        s.monitorIndex !== prev.monitorIndex ||
        s.monitor !== prev.monitor ||
        s.stageMonitorIndex !== prev.stageMonitorIndex ||
        s.stageMonitor !== prev.stageMonitor
      ) {
        void fetchMonitors()
      }
    })
    let lostBefore = island.get().screenLost?.screens
    const offLost = island.subscribe(() => {
      const now = island.get().screenLost?.screens
      if (now === lostBefore) return
      lostBefore = now
      void fetchMonitors()
    })
    return () => {
      offChoice()
      offLost()
    }
  }, [fetchMonitors])

  // The pick is by display, not by place in the list, which can change while
  // the menu is open. The list is fetched again after every pick, so the
  // chosen index is read against the list it came from.
  const pick = (screen: Screen, key: string) =>
    void pickScreen(screen, key).finally(() => void fetchMonitors())

  // The window opens on a fresh list, and keeps it in step after.
  const attach = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return
      lookAgain()
      return followChoice()
    },
    [lookAgain, followChoice],
  )

  const displays = {
    monitors,
    desk,
    looking,
    unread,
    lookAgain,
    pick,
    main: {
      at: displayAt(monitor, monitorIndex, liveLost),
      missing: missing(monitor, liveLost),
      lost: liveLost,
      why: live?.why,
    },
    stage: {
      at: displayAt(stageMonitor, stageMonitorIndex, stageLost),
      missing: missing(stageMonitor, stageLost),
      lost: stageLost,
      why: stage?.why,
    },
  }
  return { attach, displays }
}

export type Displays = ReturnType<typeof useDisplays>["displays"]
