import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { notify } from "@/engine/notify"
import { useAudioStore } from "@/stores/audio-store"
import { keysTaken } from "./close-focus"
import { serviceKeys } from "./service-keys"
import type { ActionId } from "./hotkeys"
import type { DeviceInfo } from "@/types"

/** The Settings sections, in the order the nav lists them. */
export const SETTINGS_SECTIONS = [
  "audio",
  "speech",
  "bible",
  "detection",
  "words",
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
  /** The action whose new key the next press gives, in Shortcuts. */
  changingKey: ActionId | null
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

/** What opens Settings in the top bar: the gear, or the More button in a window too narrow for the gear. */
export function settingsButton(): HTMLElement | null {
  const gear = document.querySelector<HTMLElement>("[data-settings-gear]")
  if (!gear || getComputedStyle(gear).display !== "none") return gear
  return document.querySelector<HTMLElement>('[data-slot="top-bar"] [data-more]')
}

/**
 * Put focus back where it was when Settings opened. When that is gone, such
 * as Fix mic leaving once the mic came back, it goes to {@link settingsButton}.
 * What the operator pressed to close Settings keeps the keys if it took them.
 * False when neither is on the page, so Radix can put focus somewhere itself.
 */
export function restoreSettingsFocus(): boolean {
  const back = opener?.isConnected ? opener : settingsButton()
  opener = null
  if (!keysTaken()) back?.focus()
  return back !== null
}

export const useSettingsDialogStore = create<SettingsDialogState>((set, get) => ({
  isOpen: false,
  activeSection: "audio",
  changingKey: null,
  openSettings: (section) => {
    if (!get().isOpen) {
      const focused = document.activeElement
      opener = focused instanceof HTMLElement ? focused : null
    }
    set((state) => ({
      isOpen: true,
      activeSection: section ?? state.activeSection,
      changingKey: null,
    }))
    void refreshDevices()
  },
  closeSettings: () => {
    set({ isOpen: false, changingKey: null })
    // A half-typed key would still be there, unexplained, the next time Settings opens.
    serviceKeys.cancelDrafts()
  },
  setActiveSection: (activeSection) => {
    set({ activeSection, changingKey: null })
    if (activeSection === "audio") void refreshDevices()
  },
}))

export function openSettings(section?: SettingsSection) {
  useSettingsDialogStore.getState().openSettings(section)
}

/** Open Settings on Shortcuts, waiting for the new key for `id`. */
export function chooseKey(id: ActionId) {
  openSettings("shortcuts")
  useSettingsDialogStore.setState({ changingKey: id })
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
