import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { notify } from "@/engine/notify"
import { useAudioStore } from "@/stores/audio-store"
import { keysTaken } from "./close-focus"
import { serviceKeys } from "./service-keys"
import type { DeviceInfo } from "@/types"

/** The Settings sections, in the order the nav lists them. */
export const SETTINGS_SECTIONS = [
  "audio",
  "speech",
  "bible",
  "detection",
  "words",
  "sound",
  "remote",
  "ndi",
  "cloud",
  "api-keys",
  "shortcuts",
  "help",
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

interface SettingsDialogState {
  isOpen: boolean
  activeSection: SettingsSection
  openSettings: (section?: SettingsSection) => void
  closeSettings: () => void
  setActiveSection: (section: SettingsSection) => void
}

/**
 * What had focus when Settings opened. Settings has no trigger of its own:
 * the top bar, the island and other dialogs open it. Focus goes back here
 * when it closes.
 */
let opener: HTMLElement | null = null

/** The top bar's Settings gear, where focus goes when the opener is gone. */
const GEAR = "[data-settings-gear]"

/**
 * Put focus back where it was when Settings opened. When that is gone, such
 * as Fix mic leaving once the mic came back, it goes to the Settings gear.
 * What the operator pressed to close Settings keeps the keys if it took them.
 * False when neither is on the page, so Radix can put focus somewhere itself.
 */
export function restoreSettingsFocus(): boolean {
  const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>(GEAR)
  opener = null
  if (!keysTaken()) back?.focus()
  return back !== null
}

export const useSettingsDialogStore = create<SettingsDialogState>((set, get) => ({
  isOpen: false,
  activeSection: "audio",
  openSettings: (section) => {
    if (!get().isOpen) {
      const focused = document.activeElement
      opener = focused instanceof HTMLElement ? focused : null
    }
    set((state) => ({ isOpen: true, activeSection: section ?? state.activeSection }))
    void refreshDevices()
  },
  closeSettings: () => {
    set({ isOpen: false })
    // A half-typed key would still be there, unexplained, the next time Settings opens.
    serviceKeys.cancelDrafts()
  },
  setActiveSection: (activeSection) => {
    set({ activeSection })
    if (activeSection === "audio" || activeSection === "sound") void refreshDevices()
  },
}))

export function openSettings(section?: SettingsSection) {
  useSettingsDialogStore.getState().openSettings(section)
}

/** Counts the looks, so a slow older one can't bring back an unplugged mic. */
let looks = 0

/**
 * Read the mics again, so one plugged in since the last look is listed. Gives
 * why the list couldn't be read, null when it was, and undefined when a newer
 * look replaced this one. Quiet leaves saying the failure to the caller.
 */
export async function refreshDevices(quiet = false): Promise<string | null | undefined> {
  const look = ++looks
  try {
    const devices = await invoke<DeviceInfo[]>("get_audio_devices")
    if (look !== looks) return undefined
    useAudioStore.getState().setDevices(devices)
    notify.clear("mic-list")
    return null
  } catch (e) {
    if (look !== looks) return undefined
    // Hark's own commands fail with a string. Anything else is a browser dev
    // session with no backend, and the list stays as it was.
    if (typeof e !== "string") return null
    if (!quiet) sayMicListFailed(e)
    return e
  }
}

/** Say on the island that the mics couldn't be listed. */
export function sayMicListFailed(why: string): void {
  notify.error("Hark couldn't list the mics", { id: "mic-list", detail: why })
}
