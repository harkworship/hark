import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import { availableMonitors } from "@tauri-apps/api/window"

/**
 * Live-output display preferences shared by the broadcast-settings Output tab
 * and the Program panel's output control, so both see the same monitors and
 * open/closed state.
 *
 * Monitor indices persist, and the audience output picks a secondary screen on
 * first run, so outputs open on the monitors set in preferences.
 */
interface OutputState {
  /** Index into the monitor list to open the fullscreen audience output on. */
  monitorIndex: number
  /** Whether the live-output window is currently shown. */
  outputOpen: boolean
  /** Index into the monitor list to open the stage display on. */
  stageMonitorIndex: number
  /** Whether the stage-display window is currently shown. */
  stageOpen: boolean
  setMonitorIndex: (monitorIndex: number) => void
  setOutputOpen: (outputOpen: boolean) => void
  setStageMonitorIndex: (stageMonitorIndex: number) => void
  setStageOpen: (stageOpen: boolean) => void
}

export const useOutputStore = create<OutputState>((set) => ({
  monitorIndex: 0,
  outputOpen: false,
  stageMonitorIndex: 0,
  stageOpen: false,
  setMonitorIndex: (monitorIndex) => set({ monitorIndex }),
  setOutputOpen: (outputOpen) => set({ outputOpen }),
  setStageMonitorIndex: (stageMonitorIndex) => set({ stageMonitorIndex }),
  setStageOpen: (stageOpen) => set({ stageOpen }),
}))

// The target monitors persist to output.json. The Program panel and stage
// controls read the same values.

let outStore: Store | null = null
let hydrated = false

export async function hydrateOutput(): Promise<void> {
  if (hydrated) return
  hydrated = true
  try {
    outStore = await load("output.json", { autoSave: false, defaults: {} })
    const saved = await outStore.get<number>("monitorIndex")
    const savedStage = await outStore.get<number>("stageMonitorIndex")
    if (typeof saved === "number") {
      useOutputStore.setState({ monitorIndex: saved })
    } else {
      // First run: target a secondary screen if present, so the output doesn't
      // cover the operator's main screen. Primary is the one at (0,0).
      const monitors = await availableMonitors()
      if (monitors.length > 1) {
        const primaryIdx = monitors.findIndex((m) => m.position.x === 0 && m.position.y === 0)
        const secondaryIdx = monitors.findIndex((_, i) => i !== primaryIdx)
        if (secondaryIdx >= 0) useOutputStore.setState({ monitorIndex: secondaryIdx })
      }
    }
    if (typeof savedStage === "number") {
      useOutputStore.setState({ stageMonitorIndex: savedStage })
    }
    useOutputStore.subscribe((state, prev) => {
      if (
        state.monitorIndex === prev.monitorIndex &&
        state.stageMonitorIndex === prev.stageMonitorIndex
      )
        return
      void Promise.all([
        outStore?.set("monitorIndex", state.monitorIndex),
        outStore?.set("stageMonitorIndex", state.stageMonitorIndex),
      ]).then(() => outStore?.save())
    })
  } catch {
    console.warn("[output] Failed to hydrate output preferences")
  }
}
