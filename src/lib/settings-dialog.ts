import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { useAudioStore } from "@/stores/audio-store"
import { serviceKeys } from "./service-keys"
import type { DeviceInfo } from "@/types"

/** The Settings sections, in the order the nav lists them. */
export const SETTINGS_SECTIONS = [
  "audio",
  "speech",
  "bible",
  "detection",
  "remote",
  "ndi",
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
 * False when neither is on the page, so Radix can put focus somewhere itself.
 */
export function restoreSettingsFocus(): boolean {
  const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>(GEAR)
  opener = null
  back?.focus()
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
    if (activeSection === "audio") void refreshDevices()
  },
}))

export function openSettings(section?: SettingsSection) {
  useSettingsDialogStore.getState().openSettings(section)
}

/** Read the mics again, so one plugged in since the last look is listed. */
export async function refreshDevices(): Promise<void> {
  try {
    useAudioStore.getState().setDevices(await invoke<DeviceInfo[]>("get_audio_devices"))
  } catch {
    // A browser dev session has no backend. The list stays as it was.
  }
}
