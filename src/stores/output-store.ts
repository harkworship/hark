import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { availableMonitors, currentMonitor, primaryMonitor } from "@tauri-apps/api/window"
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

/** The displays connected now, and which of them is the operator's own. */
interface Displays {
  list: Monitor[]
  own: Monitor | null
}

/**
 * The operator's own display is the primary one. Where the system names none,
 * as under Wayland, it is the one Hark's window is on, and failing that the
 * one at (0,0). The list is empty when it can't be read.
 */
export async function readDisplays(): Promise<Displays> {
  const [list, primary] = await Promise.all([
    availableMonitors().catch(() => []),
    primaryMonitor().catch(() => null),
  ])
  const own =
    primary ??
    (await currentMonitor().catch(() => null)) ??
    list.find((m) => m.position.x === 0 && m.position.y === 0) ??
    null
  return { list, own }
}

const samePlace = (a: Display, b: Display) =>
  a.position.x === b.position.x && a.position.y === b.position.y

function isOwn({ list, own }: Displays, m: Display): boolean {
  if (!own) return false
  if (samePlace(m, own)) return true
  // One kept from before the displays were rearranged is told by its name.
  return m.name !== null && m.name === own.name && list.filter((o) => o.name === m.name).length < 2
}

/** Main has no display of its own yet: none was picked, and none but the operator's was there. */
export function mainUnplaced(
  displays: Displays,
  s: Pick<OutputState, "picked" | "monitor">,
): boolean {
  return !s.picked.live && (!s.monitor || isOwn(displays, s.monitor))
}

/**
 * The display Main takes until the operator picks one: a secondary screen,
 * so the output doesn't cover the operator's own. Not the display `avoid` is
 * on, where the other screen is. Null with one display.
 */
export function secondaryDisplay(
  displays: Displays,
  avoid?: Display | null,
): Pick<OutputState, "monitorIndex" | "monitor"> | null {
  const { list } = displays
  if (list.length < 2) return null
  const index = list.findIndex((m) => !isOwn(displays, m) && !(avoid && samePlace(m, avoid)))
  const display = index < 0 ? null : asDisplay(list[index])
  if (!display) return null
  return {
    monitorIndex: index,
    monitor: { ...display, nameUnique: nameIsOwn(list, list[index]!) },
  }
}

/**
 * The display Stage takes until the operator picks one: a free secondary
 * screen, so it covers neither the operator's own nor the room's. While
 * Main's display isn't known or isn't connected, the first secondary one is
 * kept for Main. With none free, it is the operator's own.
 */
export function stageDisplay(
  displays: Displays,
  s: OutputState,
): Pick<OutputState, "stageMonitorIndex" | "stageMonitor"> {
  const { list } = displays
  const main = s.shownOn.live ?? s.monitor ?? list[s.monitorIndex]
  // By name too, since Main is found by its name after its display moves.
  const named = mainUnplaced(displays, s) ? [] : list.filter((m) => m.name === main?.name)
  const room =
    named.find((m) => main && samePlace(m, main)) ?? named[0] ?? secondaryDisplay(displays)?.monitor
  const free = secondaryDisplay(displays, room)
  if (free) return { stageMonitorIndex: free.monitorIndex, stageMonitor: free.monitor }
  const own = list.findIndex((m) => isOwn(displays, m))
  return { stageMonitorIndex: Math.max(own, 0), stageMonitor: null }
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
  const picked = { live: typeof saved === "number", stage: typeof savedStage === "number" }
  useOutputStore.setState({ picked })
  const displays = picked.live && picked.stage ? null : await readDisplays()
  if (typeof saved === "number") {
    useOutputStore.setState({
      monitorIndex: saved,
      monitor: asDisplay(await outStore.get("monitor")),
    })
  } else if (displays) {
    // First run: target a secondary screen if present.
    const secondary = secondaryDisplay(displays)
    if (secondary) useOutputStore.setState(secondary)
  }
  if (typeof savedStage === "number") {
    useOutputStore.setState({
      stageMonitorIndex: savedStage,
      stageMonitor: asDisplay(await outStore.get("stageMonitor")),
    })
  } else if (displays) {
    useOutputStore.setState(stageDisplay(displays, useOutputStore.getState()))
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
