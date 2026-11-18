import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import type { NdiResolution, NdiFrameRate, NdiAlphaMode } from "@/types/ndi"

export type NdiOutputId = "audience" | "stage"

/** Per-output NDI configuration. `enabled` is session state (not persisted). */
export interface NdiOutputConfig {
  enabled: boolean
  sourceName: string
  resolution: NdiResolution
  frameRate: NdiFrameRate
  alphaMode: NdiAlphaMode
}

interface NdiState {
  audience: NdiOutputConfig
  stage: NdiOutputConfig
  setOutput: (id: NdiOutputId, patch: Partial<NdiOutputConfig>) => void
}

const DEFAULT_AUDIENCE: NdiOutputConfig = {
  enabled: false,
  sourceName: "Hark (Audience)",
  resolution: "r720p",
  frameRate: "fps30",
  // Audience graphics are a key/fill source — straight alpha by default.
  alphaMode: "straightAlpha",
}

const DEFAULT_STAGE: NdiOutputConfig = {
  enabled: false,
  sourceName: "Hark (Stage)",
  resolution: "r720p",
  frameRate: "fps30",
  // Stage display is opaque.
  alphaMode: "noneOpaque",
}

export const useNdiStore = create<NdiState>((set) => ({
  audience: { ...DEFAULT_AUDIENCE },
  stage: { ...DEFAULT_STAGE },
  setOutput: (id, patch) =>
    set((s) => ({ [id]: { ...s[id], ...patch } }) as Partial<NdiState>),
}))

// ── Persistence (ndi.json) — only the profile (name/res/fps/alpha) survives a
// restart; `enabled` always starts false so the app never auto-broadcasts on boot.

type NdiProfile = Pick<NdiOutputConfig, "sourceName" | "resolution" | "frameRate" | "alphaMode">

const profileOf = (c: NdiOutputConfig): NdiProfile => ({
  sourceName: c.sourceName,
  resolution: c.resolution,
  frameRate: c.frameRate,
  alphaMode: c.alphaMode,
})

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 300

async function getStore(): Promise<Store> {
  if (!tauriStore) tauriStore = await load("ndi.json", { autoSave: false, defaults: {} })
  return tauriStore
}

export function hydrateNdi(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getStore()
      const audience = (await store.get("audience")) as Partial<NdiProfile> | undefined
      const stage = (await store.get("stage")) as Partial<NdiProfile> | undefined
      useNdiStore.setState({
        audience: { ...DEFAULT_AUDIENCE, ...audience, enabled: false },
        stage: { ...DEFAULT_STAGE, ...stage, enabled: false },
      })
      useNdiStore.subscribe((state, prev) => {
        if (state.audience === prev.audience && state.stage === prev.stage) return
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = setTimeout(() => {
          saveTimer = null
          pendingSave = pendingSave.then(persist)
        }, SAVE_DEBOUNCE_MS)
      })
    } catch {
      console.warn("[ndi] Failed to load persisted config, using defaults")
    }
  })()
  return hydrationPromise
}

async function persist(): Promise<void> {
  try {
    const store = await getStore()
    const { audience, stage } = useNdiStore.getState()
    await store.set("audience", profileOf(audience))
    await store.set("stage", profileOf(stage))
    await store.save()
  } catch {
    console.warn("[ndi] Failed to persist config")
  }
}
