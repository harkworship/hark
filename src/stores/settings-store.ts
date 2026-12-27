import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { flag, number, oneOf, text } from "@/lib/saved-value"
import { invoke } from "@tauri-apps/api/core"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"
import type { SoundColours, SoundLook } from "@/types/sound-background"
import { DEFAULT_SOUND_COLOURS, SOUND_COLOURS } from "@/lib/sound-colours"
import { normalizeLegacyTransition } from "@/lib/transition"
import {
  clashedOverrides,
  KEY_LAYOUT,
  sanitizeOverrides,
  type KeyClash,
  type Overrides,
} from "@/lib/hotkeys"

type SttProvider = "deepgram" | "whisper"

/**
 * The lowest confidence threshold. The backend only marks hits it is at least
 * this sure of for queueing, so a lower threshold would change nothing.
 */
export const MIN_CONFIDENCE_THRESHOLD = 0.8

/** Keep a threshold between the floor and 1. Anything that is not a number gets the floor. */
export function clampThreshold(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MIN_CONFIDENCE_THRESHOLD
  return Math.min(1, Math.max(MIN_CONFIDENCE_THRESHOLD, value))
}

export const DEFAULT_SERMON_MINUTES = 35
export const MAX_SERMON_MINUTES = 240

/** A sermon target in whole minutes, 1 to 240. Anything that is not a number gets the default. */
export function clampSermonMinutes(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SERMON_MINUTES
  return Math.min(MAX_SERMON_MINUTES, Math.max(1, Math.round(value)))
}

/** Word size runs from the theme's own size to twice it, in steps of a tenth. */
export const WORD_SIZE_MIN = 100
export const WORD_SIZE_MAX = 200
export const WORD_SIZE_STEP = 10

/** A word size in percent on the slider's steps. Anything that is not a number gets 100. */
export function clampWordSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return WORD_SIZE_MIN
  const step = Math.round(value / WORD_SIZE_STEP) * WORD_SIZE_STEP
  return Math.min(WORD_SIZE_MAX, Math.max(WORD_SIZE_MIN, step))
}

/** One to four `#rrggbb` colours, or undefined when there is none to use. */
function soundColourList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const colours = value.filter(
    (c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
  )
  return colours.length > 0 ? colours.slice(0, SOUND_COLOURS) : undefined
}

/** A strength from 0 (calm) to 100 (lively). Anything that is not a number gets the middle. */
function clampSoundStrength(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 50
  return Math.min(100, Math.max(0, Math.round(value)))
}

interface SettingsState {
  deepgramApiKey: string | null
  audioDeviceId: string | null
  gain: number
  /** Sure verses and songs Hark hears join the schedule. Replaces the old
   *  `autoMode` key, which nothing read, so its saved `false` cannot turn
   *  this off for people who never chose that. */
  addHeardToSchedule: boolean
  /** When on, high-confidence direct detections go to Live on their own. */
  autoTake: boolean
  /** How sure Hark must be before a hit counts as sure, 0.80 to 1. */
  confidenceThreshold: number
  sttProvider: SttProvider
  /** Opt-in: write each session's final transcript fragments to disk
   *  (App Data/transcripts) as raw material for detection tuning. */
  saveTranscripts: boolean
  /** Phones on the network with the key may run Hark (HTTP).
   *  Not saved: it starts off each time Hark opens. */
  remoteControl: boolean
  /** Control pads on the network may run Hark (OSC), with no key.
   *  Not saved: it starts off each time Hark opens. */
  oscControl: boolean
  /** Phones off this network may connect through the relay while the phone
   *  server runs. Not saved: it starts off each time Hark opens. */
  remoteRelay: boolean
  /** A preacher phone may show the heard card. Saved. */
  preacherCanShowHeard: boolean
  /** A preacher phone may blank the screens. Saved. */
  preacherCanBlank: boolean
  /** App-wide fallback transition for content with no theme/slide of its own (e.g. media). */
  defaultTransition: TransitionSpec
  /** Hymnal slug that spoken hymn NUMBERS resolve against ("hymn 250").
   *  Titles search all hymnals; numbers need one deterministic target. */
  numberHymnal: string
  /** Slugs of the hymnals turned off in Manage hymnals. Songs from them aren't
   *  listed, found or heard, but ones already chosen keep working. */
  hymnalsOff: string[]
  /** AI inference device: "auto" tries the GPU (DirectML/Vulkan) and falls
   *  back to CPU; "cpu" keeps all AI work on the processor. */
  aiAcceleration: "auto" | "cpu"
  /** How long the sermon should run, in whole minutes. The Sermon timer warns near it. */
  sermonTargetMinutes: number
  /** First launch setup is finished, or was never needed, so it never shows again. */
  setupDone: boolean
  /** The tour has offered itself once after setup. Help in Settings still starts it. */
  tourOffered: boolean
  /** Keys the operator changed, by action. An action not listed has its default. */
  hotkeys: Overrides
  /** The key layout last seen, so a moved key is announced once. See KEY_LAYOUT. */
  keyLayout: number
  /** Verses and hymns stay at their theme's full size on screen. What doesn't
   *  fit goes on to the next slide, in whole lines. Off, words shrink to fit,
   *  down to three quarters of their size, before they move on. */
  keepWordsLarge: boolean
  /** How big verses and hymn words draw on the screens, in percent of their
   *  theme's size, 100 to 200. Slides split for the bigger words. */
  wordSize: number
  /** Sermon asks Hark Cloud for a summary. Off, Sermon still runs the timer and sends nothing. */
  summariesEnabled: boolean
  /** When a sermon ends, its summary is saved as a file in `summaryFolder`. */
  autoSaveSummaries: boolean
  /** The folder auto-save writes to. Empty until the operator chooses one. */
  summaryFolder: string
  /** Look for sermon summary slides. Empty means the Notes built-in. */
  summaryThemeId: string
  /** The background moves with the music behind hymns and songs. */
  soundBackground: boolean
  soundLook: SoundLook
  soundColours: SoundColours
  /** The operator's own colours for it, one to four. */
  soundOwnColours: string[]
  /** How strongly it follows the music, 0 to 100. */
  soundStrength: number
  /** The input the music comes in on. Null follows the microphone choice. */
  soundDeviceId: string | null
  /** It moves behind verses and slides too. */
  soundOnReadings: boolean

  setDeepgramApiKey: (key: string | null) => void
  setAudioDeviceId: (id: string | null) => void
  setGain: (gain: number) => void
  setAddHeardToSchedule: (add: boolean) => void
  setAutoTake: (auto: boolean) => void
  setConfidenceThreshold: (threshold: number) => void
  setSttProvider: (provider: SttProvider) => void
  setSaveTranscripts: (save: boolean) => void
  setRemoteControl: (on: boolean) => void
  setOscControl: (on: boolean) => void
  setRemoteRelay: (on: boolean) => void
  setPreacherCanShowHeard: (on: boolean) => void
  setPreacherCanBlank: (on: boolean) => void
  setDefaultTransition: (transition: TransitionSpec) => void
  setNumberHymnal: (slug: string) => void
  /** Resolves once detection and search have the new set. */
  setHymnalsOff: (slugs: string[]) => Promise<void>
  setAiAcceleration: (mode: "auto" | "cpu") => void
  setSermonTargetMinutes: (minutes: number) => void
  setSetupDone: (done: boolean) => void
  setTourOffered: (offered: boolean) => void
  setHotkeys: (hotkeys: Overrides) => void
  setKeepWordsLarge: (large: boolean) => void
  setWordSize: (percent: number) => void
  setSummariesEnabled: (on: boolean) => void
  setAutoSaveSummaries: (on: boolean) => void
  setSummaryFolder: (folder: string) => void
  setSummaryThemeId: (id: string) => void
  setSoundBackground: (on: boolean) => void
  setSoundLook: (look: SoundLook) => void
  setSoundColours: (from: SoundColours) => void
  setSoundOwnColours: (colours: string[]) => void
  setSoundStrength: (strength: number) => void
  setSoundDeviceId: (id: string | null) => void
  setSoundOnReadings: (on: boolean) => void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  deepgramApiKey: null,
  audioDeviceId: null,
  gain: 1.0,
  addHeardToSchedule: true,
  autoTake: false,
  confidenceThreshold: MIN_CONFIDENCE_THRESHOLD,
  sttProvider: "whisper",
  saveTranscripts: false,
  remoteControl: false,
  oscControl: false,
  remoteRelay: false,
  preacherCanShowHeard: false,
  preacherCanBlank: false,
  defaultTransition: DEFAULT_TRANSITION,
  numberHymnal: "sda",
  hymnalsOff: [],
  aiAcceleration: "auto",
  sermonTargetMinutes: DEFAULT_SERMON_MINUTES,
  setupDone: false,
  tourOffered: false,
  hotkeys: {},
  keyLayout: KEY_LAYOUT,
  keepWordsLarge: true,
  wordSize: WORD_SIZE_MIN,
  summariesEnabled: true,
  autoSaveSummaries: false,
  summaryFolder: "",
  summaryThemeId: "",
  soundBackground: false,
  soundLook: "glow",
  soundColours: "match",
  soundOwnColours: DEFAULT_SOUND_COLOURS,
  soundStrength: 50,
  soundDeviceId: null,
  soundOnReadings: false,

  setDeepgramApiKey: (deepgramApiKey) => set({ deepgramApiKey }),
  setAudioDeviceId: (audioDeviceId) => set({ audioDeviceId }),
  setGain: (gain) => set({ gain }),
  setAddHeardToSchedule: (addHeardToSchedule) => set({ addHeardToSchedule }),
  setAutoTake: (autoTake) => set({ autoTake }),
  setConfidenceThreshold: (threshold) => {
    if (Number.isFinite(threshold)) set({ confidenceThreshold: clampThreshold(threshold) })
  },
  setSttProvider: (sttProvider) => set({ sttProvider }),
  setSaveTranscripts: (saveTranscripts) => set({ saveTranscripts }),
  setRemoteControl: (remoteControl) => set({ remoteControl }),
  setOscControl: (oscControl) => set({ oscControl }),
  setRemoteRelay: (remoteRelay) => set({ remoteRelay }),
  setPreacherCanShowHeard: (preacherCanShowHeard) => set({ preacherCanShowHeard }),
  setPreacherCanBlank: (preacherCanBlank) => set({ preacherCanBlank }),
  setDefaultTransition: (defaultTransition) => set({ defaultTransition }),
  setNumberHymnal: (numberHymnal) => {
    set({ numberHymnal })
    void invoke("set_number_hymnal", { slug: numberHymnal })
  },
  setHymnalsOff: (hymnalsOff) => {
    set({ hymnalsOff })
    return invoke("set_hymnals_off", { slugs: hymnalsOff })
  },
  setAiAcceleration: (aiAcceleration) => {
    set({ aiAcceleration })
    void invoke("set_ai_acceleration", { mode: aiAcceleration })
  },
  setSermonTargetMinutes: (minutes) => {
    if (Number.isFinite(minutes)) set({ sermonTargetMinutes: clampSermonMinutes(minutes) })
  },
  setSetupDone: (setupDone) => set({ setupDone }),
  setTourOffered: (tourOffered) => set({ tourOffered }),
  setHotkeys: (hotkeys) => set({ hotkeys }),
  setKeepWordsLarge: (keepWordsLarge) => set({ keepWordsLarge }),
  setWordSize: (percent) => set({ wordSize: clampWordSize(percent) }),
  setSummariesEnabled: (summariesEnabled) => set({ summariesEnabled }),
  setAutoSaveSummaries: (autoSaveSummaries) => set({ autoSaveSummaries }),
  setSummaryFolder: (summaryFolder) => set({ summaryFolder }),
  setSummaryThemeId: (summaryThemeId) => set({ summaryThemeId }),
  setSoundBackground: (soundBackground) => set({ soundBackground }),
  setSoundLook: (soundLook) => set({ soundLook }),
  setSoundColours: (soundColours) => set({ soundColours }),
  setSoundOwnColours: (colours) => {
    const soundOwnColours = soundColourList(colours)
    if (soundOwnColours) set({ soundOwnColours })
  },
  setSoundStrength: (strength) => set({ soundStrength: clampSoundStrength(strength) }),
  setSoundDeviceId: (soundDeviceId) => set({ soundDeviceId }),
  setSoundOnReadings: (soundOnReadings) => set({ soundOnReadings }),
}))

/** Mic boost runs from nothing to twice as loud, and 1 leaves the mic as it is. */
function savedGain(v: unknown): number | undefined {
  const gain = number(v)
  return gain === undefined ? undefined : Math.min(2, Math.max(0, gain))
}

/**
 * The settings on disk, each with how its saved value is read. One that isn't
 * a value the setting can have reads as undefined, and its default stands.
 */
const SAVED = {
  deepgramApiKey: text,
  audioDeviceId: text,
  gain: savedGain,
  addHeardToSchedule: flag,
  autoTake: flag,
  // A threshold saved by an older version can sit below the floor.
  confidenceThreshold: clampThreshold,
  sttProvider: oneOf<SttProvider>("deepgram", "whisper"),
  saveTranscripts: flag,
  preacherCanShowHeard: flag,
  preacherCanBlank: flag,
  defaultTransition: normalizeLegacyTransition,
  numberHymnal: (v) => text(v) || undefined,
  hymnalsOff: (v) =>
    Array.isArray(v) ? v.filter((slug): slug is string => typeof slug === "string") : undefined,
  aiAcceleration: oneOf<"auto" | "cpu">("auto", "cpu"),
  sermonTargetMinutes: clampSermonMinutes,
  setupDone: flag,
  tourOffered: flag,
  // A saved key that is not a binding, or clashes, falls back to its default.
  hotkeys: sanitizeOverrides,
  keyLayout: number,
  keepWordsLarge: flag,
  wordSize: clampWordSize,
  summariesEnabled: flag,
  autoSaveSummaries: flag,
  summaryFolder: text,
  summaryThemeId: text,
  soundBackground: flag,
  soundLook: oneOf<SoundLook>("glow", "waves", "rays"),
  soundColours: oneOf<SoundColours>("match", "church", "own"),
  soundOwnColours: soundColourList,
  soundStrength: clampSoundStrength,
  soundDeviceId: text,
  soundOnReadings: flag,
} satisfies { [K in keyof SettingsState]?: (saved: unknown) => SettingsState[K] | undefined }

type PersistedKey = keyof typeof SAVED
const PERSISTED_KEYS = Object.keys(SAVED) as PersistedKey[]

/**
 * Settings an older Hark saved that no longer exist: the key and the model for
 * the summary service it used before Hark Cloud. They are not read, and the
 * next save takes them out of the file, so the old key does not stay on disk.
 */
const RETIRED_KEYS = ["openrouterApiKey", "summaryModel"]

/** The file still holds a retired setting, so the next save takes it out. */
let retiredOnDisk = false

/** What changed in the keys since the operator last opened Hark. */
export interface KeyNotice {
  /** The default keys moved since the layout they last saw. */
  moved: boolean
  /** Their own keys that clashed and are back to their defaults. */
  clashed: KeyClash[]
}

let keyNotice: KeyNotice | null = null

/** The key notice hydration found, once. Null when nothing changed. */
export function takeKeyNotice(): KeyNotice | null {
  const n = keyNotice
  keyNotice = null
  return n
}

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null

async function getStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("settings.json")
  }
  return tauriStore
}

/** Load all persisted settings into the Zustand store. Safe to call more
 *  than once or concurrently. The first call does the work and later
 *  callers await the same promise. */
export function hydrateSettings(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getStore()
    const saved: Partial<Record<PersistedKey, unknown>> = {}
    const patch: Partial<SettingsState> = {}
    for (const key of PERSISTED_KEYS) {
      const value = await store.get(key)
      if (value === undefined || value === null) continue
      saved[key] = value
      const read = SAVED[key](value)
      if (read !== undefined) Object.assign(patch, { [key]: read })
    }
    for (const key of RETIRED_KEYS) {
      if ((await store.get(key)) != null) retiredOnDisk = true
    }
    // First launch setup is for a fresh install: no mic chosen and no
    // Deepgram key. A copy of Hark from before setup existed never stored
    // setupDone, so one with either skips it. So does one with a saved speech
    // choice, which covers Whisper on the system default mic: every save wrote
    // all the keys, so a file with sttProvider and no setupDone is from before
    // setup existed. A stored "not done" means setup was started and not
    // finished, so it shows again.
    if (
      patch.setupDone === undefined &&
      (saved.audioDeviceId || saved.deepgramApiKey || saved.sttProvider)
    ) {
      patch.setupDone = true
    }
    // Someone past setup on an older layout learned other keys. A fresh
    // install has nothing to unlearn.
    const moved = patch.setupDone === true && (patch.keyLayout ?? 1) < KEY_LAYOUT
    const clashed = clashedOverrides(saved.hotkeys, patch.hotkeys ?? {})
    keyNotice = moved || clashed.length > 0 ? { moved, clashed } : null
    if (moved) patch.keyLayout = KEY_LAYOUT
    if (Object.keys(patch).length > 0) {
      useSettingsStore.setState(patch)
    }

    // Sync number_hymnal to the Rust backend after hydration.
    void invoke("set_number_hymnal", {
      slug: useSettingsStore.getState().numberHymnal,
    })

    void invoke("set_hymnals_off", { slugs: useSettingsStore.getState().hymnalsOff })

    // Sync the AI-acceleration preference to the Rust backend after hydration.
    void invoke("set_ai_acceleration", {
      mode: useSettingsStore.getState().aiAcceleration,
    })

    // Attach only after successful hydration so as not to overwrite disk with defaults.
    // Debounce writes, so a dragged slider (e.g. gain) coalesces into a single disk write.
    useSettingsStore.subscribe((state, prevState) => {
      if (PERSISTED_KEYS.some((k) => state[k] !== prevState[k])) scheduleSave()
    })
    // Save what the one-time notice announced.
    if (moved || clashed.length > 0 || retiredOnDisk) scheduleSave()
  })()
  return hydrationPromise
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 250

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    pendingSave = pendingSave.then(() => persistAll(useSettingsStore.getState()))
  }, SAVE_DEBOUNCE_MS)
}

/**
 * Write the settings now if a write is waiting, and wait for it. A failed
 * write reports itself. Used before the window closes.
 */
export function flushSettings(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() => persistAll(useSettingsStore.getState()))
  }
  return pendingSave
}

function persistAll(state: SettingsState): Promise<void> {
  return saveOrReport("settings.json", "settings", async () => {
    const store = await getStore()
    for (const key of PERSISTED_KEYS) {
      await store.set(key, state[key] as unknown)
    }
    if (retiredOnDisk) {
      for (const key of RETIRED_KEYS) await store.delete(key)
    }
    await store.save()
    retiredOnDisk = false
  })
}
