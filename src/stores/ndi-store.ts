import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { isObject } from "@/lib/saved-shape"
import { oneOf, text } from "@/lib/saved-value"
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
  // Audience graphics are a key/fill source, so straight alpha by default.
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
  setOutput: (id, patch) => set((s) => ({ [id]: { ...s[id], ...patch } }) as Partial<NdiState>),
}))

/** What the backend said when an output's NDI session last started or stopped. */
export interface NdiFeed {
  /** The backend started the session and it has not been stopped since. */
  on: boolean
  /**
   * The backend could not say whether the feed runs, and Hark has nothing
   * confirmed to go by. It may still be on, so `on` says nothing.
   */
  unknown: boolean
  /** Why the last start or stop failed. Cleared when a new one is asked for. */
  error: string | null
  /** Which request `error` belongs to. The switch can't say once a failed start turns it off. */
  failed?: "start" | "stop"
  /**
   * A start or stop is queued or waiting on the backend. A start takes the
   * profile when it is asked for, so the profile stays locked until all of
   * them have replied.
   */
  busy: boolean
}

export const NDI_FEED_OFF: NdiFeed = {
  on: false,
  unknown: false,
  error: null,
  busy: false,
}

/** Each output's feed as the backend reports it, apart from what was asked for. */
export const useNdiFeeds = create<Record<NdiOutputId, NdiFeed>>(() => ({
  audience: NDI_FEED_OFF,
  stage: NDI_FEED_OFF,
}))

// Only the profile (name, resolution, fps, alpha) persists to ndi.json.
// `enabled` always starts false so the app never broadcasts on boot.

type NdiProfile = Pick<NdiOutputConfig, "sourceName" | "resolution" | "frameRate" | "alphaMode">

const profileOf = (c: NdiOutputConfig): NdiProfile => ({
  sourceName: c.sourceName,
  resolution: c.resolution,
  frameRate: c.frameRate,
  alphaMode: c.alphaMode,
})

const savedResolution = oneOf<NdiResolution>("r720p", "r1080p", "r4k")
const savedFrameRate = oneOf<NdiFrameRate>(
  "fps24",
  "fps25",
  "fps2997",
  "fps30",
  "fps50",
  "fps5994",
  "fps60",
)
const savedAlphaMode = oneOf<NdiAlphaMode>("noneOpaque", "straightAlpha", "premultipliedAlpha")

/** An output as it was saved, always off. A field NDI can't use keeps its default. */
function outputFrom(saved: unknown, usual: NdiOutputConfig): NdiOutputConfig {
  const from: Record<string, unknown> = isObject(saved) ? saved : {}
  const name = text(from.sourceName)
  return {
    enabled: false,
    sourceName: name?.trim() ? name : usual.sourceName,
    resolution: savedResolution(from.resolution) ?? usual.resolution,
    frameRate: savedFrameRate(from.frameRate) ?? usual.frameRate,
    alphaMode: savedAlphaMode(from.alphaMode) ?? usual.alphaMode,
  }
}

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 300

const SEE_THROUGH_TOLD = "seeThroughTold"
let seeThroughTold = false

/**
 * True the first time a see-through audience feed starts, then never again.
 * See-through used to send the whole slide and now sends only the words, so
 * the operator hears about it once.
 */
export function firstSeeThroughStart(): boolean {
  if (seeThroughTold) return false
  seeThroughTold = true
  void saveOrReport("ndi.json", "NDI outputs", async () => {
    const store = await getStore()
    await store.set(SEE_THROUGH_TOLD, true)
    await store.save()
  })
  return true
}

async function getStore(): Promise<Store> {
  if (!tauriStore) tauriStore = await openStore("ndi.json")
  return tauriStore
}

export function hydrateNdi(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getStore()
    const audience = await store.get("audience")
    const stage = await store.get("stage")
    seeThroughTold = (await store.get(SEE_THROUGH_TOLD)) === true
    useNdiStore.setState({
      audience: outputFrom(audience, DEFAULT_AUDIENCE),
      stage: outputFrom(stage, DEFAULT_STAGE),
    })
    useNdiStore.subscribe((state, prev) => {
      if (state.audience === prev.audience && state.stage === prev.stage) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(persist)
      }, SAVE_DEBOUNCE_MS)
    })
  })()
  return hydrationPromise
}

/**
 * Write the NDI outputs now if a write is waiting, and wait for it. A failed
 * write reports itself. Used before the window closes.
 */
export function flushNdi(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(persist)
  }
  return pendingSave
}

function persist(): Promise<void> {
  return saveOrReport("ndi.json", "NDI outputs", async () => {
    const store = await getStore()
    const { audience, stage } = useNdiStore.getState()
    await store.set("audience", profileOf(audience))
    await store.set("stage", profileOf(stage))
    await store.save()
  })
}
