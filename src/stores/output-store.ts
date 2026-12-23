import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { availableMonitors } from "@tauri-apps/api/window"
import { nameIsOwn, type Display } from "@/lib/screens"

/** How a screen window got to the display it was shown on. */
export interface ShownAs {
  /**
   * The display was the screen's choice. False when the backend couldn't
   * find the choice and fell back to the primary display.
   */
  chosen: boolean
  /** The show read the window back and it wasn't on that display. */
  unconfirmed: boolean
}

/** A show that went where it was asked, or one nothing is known against. */
export const SHOWN_AS_ASKED: ShownAs = { chosen: true, unconfirmed: false }

/**
 * Live-output display preferences shared by the broadcast-settings Output tab
 * and the Program panel's output control, so both see the same monitors and
 * open/closed state.
 *
 * The chosen displays persist, and until one is chosen each output takes a
 * free secondary screen, so outputs open on the monitors set in preferences.
 * Each choice is kept as the display itself (name, place and size) and its
 * index. Show sends the display, so a list that changed since the pick never
 * moves a screen onto whatever display now sits at that index.
 */
export interface OutputState {
  /** Index into the monitor list to open the fullscreen audience output on. */
  monitorIndex: number
  /**
   * The display picked for the audience output. Null in settings saved
   * before displays were kept, and then the index is used.
   */
  monitor: Display | null
  /** Whether the live-output window is currently shown. */
  outputOpen: boolean
  /** Index into the monitor list to open the stage display on. */
  stageMonitorIndex: number
  /** The display picked for the stage display, or null as for `monitor`. */
  stageMonitor: Display | null
  /** Whether the stage-display window is currently shown. */
  stageOpen: boolean
  /** The display each screen window was last shown on, read back from the backend. */
  shownOn: { live: Display | null; stage: Display | null }
  /** How each screen window got to `shownOn`. */
  shownAs: { live: ShownAs; stage: ShownAs }
  /**
   * The backend's live frame has something in it. After the control window
   * reloads, Program starts empty while the room still shows that frame.
   */
  retainedOnAir: boolean
  /** What that frame shows, said as the on-air pill says it, or null. */
  retainedTitle: string | null
  /**
   * That frame is the one the backend kept from before this window loaded.
   * False once the backend has taken any push since.
   */
  retainedKept: boolean
  /**
   * The operator picked the screen's display, in this run or an earlier one.
   * Only a picked choice is saved. Until then the screen watch may keep the
   * choice in step for this run, but the next start picks a secondary screen
   * again.
   */
  picked: { live: boolean; stage: boolean }
  setMonitorIndex: (monitorIndex: number) => void
  setOutputOpen: (outputOpen: boolean) => void
  setStageMonitorIndex: (stageMonitorIndex: number) => void
  setStageOpen: (stageOpen: boolean) => void
}

export const useOutputStore = create<OutputState>((set) => ({
  monitorIndex: 0,
  monitor: null,
  outputOpen: false,
  stageMonitorIndex: 0,
  stageMonitor: null,
  stageOpen: false,
  shownOn: { live: null, stage: null },
  shownAs: { live: SHOWN_AS_ASKED, stage: SHOWN_AS_ASKED },
  retainedOnAir: false,
  retainedTitle: null,
  retainedKept: true,
  picked: { live: false, stage: false },
  setMonitorIndex: (monitorIndex) => set({ monitorIndex }),
  setOutputOpen: (outputOpen) => set({ outputOpen }),
  setStageMonitorIndex: (stageMonitorIndex) => set({ stageMonitorIndex }),
  setStageOpen: (stageOpen) => set({ stageOpen }),
}))

/** The room screen is open and the backend's frame there has something in it. */
export function roomShowsRetained(s: Pick<OutputState, "outputOpen" | "retainedOnAir">): boolean {
  return s.outputOpen && s.retainedOnAir
}

/** A saved display, or null when it isn't one, as in older settings. */
function asDisplay(v: unknown): Display | null {
  if (typeof v !== "object" || v === null) return null
  const d = v as Partial<Display>
  const name = d.name === null || typeof d.name === "string" ? d.name : undefined
  if (name === undefined || !d.position || !d.size) return null
  const { x, y } = d.position
  const { width, height } = d.size
  if (![x, y, width, height].every((n) => typeof n === "number")) return null
  return { name, position: { x, y }, size: { width, height }, nameUnique: d.nameUnique === true }
}

type Monitor = Awaited<ReturnType<typeof availableMonitors>>[number]

/** The display at (0,0) is the primary one, where the operator's own window is. */
const isPrimary = (m: Display) => m.position.x === 0 && m.position.y === 0

/** Main has no display of its own yet: none was picked, and none but the primary was there. */
export function mainUnplaced(s: Pick<OutputState, "picked" | "monitor">): boolean {
  return !s.picked.live && (!s.monitor || isPrimary(s.monitor))
}

/**
 * The display Main takes until the operator picks one: a secondary screen,
 * so the output doesn't cover the operator's own. Not the display `avoid` is
 * on, where the other screen is. Null with one display.
 */
export function secondaryDisplay(
  monitors: Monitor[],
  avoid?: Display | null,
): Pick<OutputState, "monitorIndex" | "monitor"> | null {
  if (monitors.length < 2) return null
  const index = monitors.findIndex(
    (m) =>
      !isPrimary(m) &&
      !(avoid && m.position.x === avoid.position.x && m.position.y === avoid.position.y),
  )
  const display = index < 0 ? null : asDisplay(monitors[index])
  if (!display) return null
  return {
    monitorIndex: index,
    monitor: { ...display, nameUnique: nameIsOwn(monitors, monitors[index]!) },
  }
}

/**
 * The display Stage takes until the operator picks one: a free secondary
 * screen, so it covers neither the operator's own nor the room's. While
 * Main's display isn't known or isn't connected, the first secondary one is
 * kept for Main. With none free, it is whichever comes first in the list.
 */
export function stageDisplay(
  monitors: Monitor[],
  s: OutputState,
): Pick<OutputState, "stageMonitorIndex" | "stageMonitor"> {
  const main = s.shownOn.live ?? s.monitor ?? monitors[s.monitorIndex]
  // By name too, since Main is found by its name after its display moves.
  const named = mainUnplaced(s) ? [] : monitors.filter((m) => m.name === main?.name)
  const room =
    named.find((m) => m.position.x === main?.position.x && m.position.y === main.position.y) ??
    named[0] ??
    secondaryDisplay(monitors)?.monitor
  const free = secondaryDisplay(monitors, room)
  return { stageMonitorIndex: free?.monitorIndex ?? 0, stageMonitor: free?.monitor ?? null }
}

// The target monitors persist to output.json. The Program panel and stage
// controls read the same values.

let outStore: Store | null = null
let hydrated = false

export async function hydrateOutput(): Promise<void> {
  if (hydrated) return
  hydrated = true
  outStore = await openStore("output.json")
  const saved = await outStore.get<number>("monitorIndex")
  const savedStage = await outStore.get<number>("stageMonitorIndex")
  useOutputStore.setState({
    picked: { live: typeof saved === "number", stage: typeof savedStage === "number" },
  })
  if (typeof saved === "number") {
    useOutputStore.setState({
      monitorIndex: saved,
      monitor: asDisplay(await outStore.get("monitor")),
    })
  } else {
    // First run: target a secondary screen if present.
    const secondary = secondaryDisplay(await availableMonitors())
    if (secondary) useOutputStore.setState(secondary)
  }
  if (typeof savedStage === "number") {
    useOutputStore.setState({
      stageMonitorIndex: savedStage,
      stageMonitor: asDisplay(await outStore.get("stageMonitor")),
    })
  } else {
    const monitors = await availableMonitors().catch(() => [])
    useOutputStore.setState(stageDisplay(monitors, useOutputStore.getState()))
  }
  useOutputStore.subscribe((state, prev) => {
    const live =
      state.picked.live &&
      (!prev.picked.live ||
        state.monitorIndex !== prev.monitorIndex ||
        state.monitor !== prev.monitor)
    const stage =
      state.picked.stage &&
      (!prev.picked.stage ||
        state.stageMonitorIndex !== prev.stageMonitorIndex ||
        state.stageMonitor !== prev.stageMonitor)
    if (!live && !stage) return
    void saveOrReport("output.json", "output screens", async () => {
      if (live) {
        await outStore?.set("monitorIndex", state.monitorIndex)
        await outStore?.set("monitor", state.monitor)
      }
      if (stage) {
        await outStore?.set("stageMonitorIndex", state.stageMonitorIndex)
        await outStore?.set("stageMonitor", state.stageMonitor)
      }
      await outStore?.save()
    })
  })
}
