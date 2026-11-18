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

export const useSettingsDialogStore = create<SettingsDialogState>((set) => ({
  isOpen: false,
  activeSection: "audio",
  openSettings: (section) => {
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
