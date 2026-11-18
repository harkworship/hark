import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import { invoke } from "@tauri-apps/api/core"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"

type SttProvider = "deepgram" | "whisper"

interface SettingsState {
  deepgramApiKey: string | null
  openaiApiKey: string | null
  claudeApiKey: string | null
  audioDeviceId: string | null
  gain: number
  autoMode: boolean
  /** When on, high-confidence direct detections auto-publish to Live (hands-off). */
  autoTake: boolean
  confidenceThreshold: number
  cooldownMs: number
  onboardingComplete: boolean
  sttProvider: SttProvider
  /** Opt-in: write each session's final transcript fragments to disk
   *  (App Data/transcripts) as raw material for detection tuning. */
  saveTranscripts: boolean
  /** App-wide fallback transition for content with no theme/slide of its own (e.g. media). */
  defaultTransition: TransitionSpec
  /** Hymnal slug that spoken hymn NUMBERS resolve against ("hymn 250").
   *  Titles search all hymnals; numbers need one deterministic target. */
  numberHymnal: string
  /** AI inference device: "auto" tries the GPU (DirectML/Vulkan) and falls
   *  back to CPU; "cpu" keeps all AI work on the processor. */
  aiAcceleration: "auto" | "cpu"
  /** API key for OpenRouter — used by the AI sermon-summary feature. */
  openrouterApiKey: string | null
  /** OpenRouter model id to use for rolling sermon summaries. */
  summaryModel: string

  setDeepgramApiKey: (key: string | null) => void
  setOpenaiApiKey: (key: string | null) => void
  setClaudeApiKey: (key: string | null) => void
  setAudioDeviceId: (id: string | null) => void
  setGain: (gain: number) => void
  setAutoMode: (auto: boolean) => void
  setAutoTake: (auto: boolean) => void
  setConfidenceThreshold: (threshold: number) => void
  setCooldownMs: (ms: number) => void
  setOnboardingComplete: (complete: boolean) => void
  setSttProvider: (provider: SttProvider) => void
  setSaveTranscripts: (save: boolean) => void
  setDefaultTransition: (transition: TransitionSpec) => void
  setNumberHymnal: (slug: string) => void
  setAiAcceleration: (mode: "auto" | "cpu") => void
  setOpenrouterApiKey: (key: string | null) => void
  setSummaryModel: (model: string) => void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  deepgramApiKey: null,
  openaiApiKey: null,
  claudeApiKey: null,
  audioDeviceId: null,
  gain: 1.0,
  autoMode: false,
  autoTake: false,
  confidenceThreshold: 0.8,
  cooldownMs: 2500,
  onboardingComplete: false,
  sttProvider: "whisper",
  saveTranscripts: false,
  defaultTransition: DEFAULT_TRANSITION,
  numberHymnal: "sda",
  aiAcceleration: "auto",
  openrouterApiKey: null,
  summaryModel: "anthropic/claude-haiku-4.5",

  setDeepgramApiKey: (deepgramApiKey) => set({ deepgramApiKey }),
  setOpenaiApiKey: (openaiApiKey) => set({ openaiApiKey }),
  setClaudeApiKey: (claudeApiKey) => set({ claudeApiKey }),
  setAudioDeviceId: (audioDeviceId) => set({ audioDeviceId }),
  setGain: (gain) => set({ gain }),
  setAutoMode: (autoMode) => set({ autoMode }),
  setAutoTake: (autoTake) => set({ autoTake }),
  setConfidenceThreshold: (confidenceThreshold) => set({ confidenceThreshold }),
  setCooldownMs: (cooldownMs) => set({ cooldownMs }),
  setOnboardingComplete: (onboardingComplete) => set({ onboardingComplete }),
  setSttProvider: (sttProvider) => set({ sttProvider }),
  setSaveTranscripts: (saveTranscripts) => set({ saveTranscripts }),
  setDefaultTransition: (defaultTransition) => set({ defaultTransition }),
  setNumberHymnal: (numberHymnal) => {
    set({ numberHymnal })
    void invoke("set_number_hymnal", { slug: numberHymnal })
  },
  setAiAcceleration: (aiAcceleration) => {
    set({ aiAcceleration })
    void invoke("set_ai_acceleration", { mode: aiAcceleration })
  },
  setOpenrouterApiKey: (openrouterApiKey) => set({ openrouterApiKey }),
  setSummaryModel: (summaryModel) => set({ summaryModel }),
}))

const PERSISTED_KEYS = [
  "deepgramApiKey",
  "openaiApiKey",
  "claudeApiKey",
  "audioDeviceId",
  "gain",
  "autoMode",
  "autoTake",
  "confidenceThreshold",
  "cooldownMs",
  "onboardingComplete",
  "sttProvider",
  "saveTranscripts",
  "defaultTransition",
  "numberHymnal",
  "aiAcceleration",
  "openrouterApiKey",
  "summaryModel",
] as const satisfies readonly (keyof SettingsState)[]

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null

async function getStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load("settings.json", { autoSave: false, defaults: {} })
  }
  return tauriStore
}

/** Load all persisted settings into the Zustand store. Idempotent and
 *  safe against concurrent callers — the first call owns the work and
 *  subsequent callers await the same promise. */
export function hydrateSettings(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getStore()
      const patch: Partial<SettingsState> = {}
      for (const key of PERSISTED_KEYS) {
        const value = await store.get(key)
        if (value !== undefined && value !== null) {
          ;(patch as Record<string, unknown>)[key] = value
        }
      }
      if (Object.keys(patch).length > 0) {
        useSettingsStore.setState(patch)
      }

      // Sync number_hymnal to the Rust backend after hydration.
      void invoke("set_number_hymnal", {
        slug: useSettingsStore.getState().numberHymnal,
      })

      // Sync the AI-acceleration preference to the Rust backend after hydration.
      void invoke("set_ai_acceleration", {
        mode: useSettingsStore.getState().aiAcceleration,
      })

      // Attach only after successful hydration so as not to overwrite disk with defaults.
      // Debounce writes, so a dragged slider (e.g. gain) coalesces into a single disk write.
      useSettingsStore.subscribe((state, prevState) => {
        const changed = PERSISTED_KEYS.some((k) => state[k] !== prevState[k])
        if (!changed) return
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = setTimeout(() => {
          saveTimer = null
          pendingSave = pendingSave.then(() =>
            persistAll(useSettingsStore.getState())
          )
        }, SAVE_DEBOUNCE_MS)
      })
    } catch {
      console.warn("[settings] Failed to load persisted state, using defaults")
    }
  })()
  return hydrationPromise
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 250

async function persistAll(state: SettingsState): Promise<void> {
  try {
    const store = await getStore()
    for (const key of PERSISTED_KEYS) {
      await store.set(key, state[key] as unknown)
    }
    await store.save()
  } catch {
    console.warn("[settings] Failed to persist settings")
  }
}
