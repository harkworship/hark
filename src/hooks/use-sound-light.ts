import { lightOver, useBroadcastStore, type Behind } from "@/stores/broadcast-store"
import { useBrandStore } from "@/stores/brand-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import type { SoundLight } from "@/types/sound-background"

type Broadcast = ReturnType<typeof useBroadcastStore.getState>

/** The light over what `behind` picks, kept up to date with the choices in Settings. */
export function useSoundLight(behind: (s: Broadcast) => Behind): SoundLight {
  useSettingsStore((s) => s.soundLook)
  useSettingsStore((s) => s.soundStrength)
  useSettingsStore((s) => s.soundColours)
  useSettingsStore((s) => s.soundOwnColours)
  useBrandStore((s) => s.colours)
  useSoundBackground((s) => s.pictures)
  return JSON.parse(useBroadcastStore((s) => JSON.stringify(lightOver(behind(s))))) as SoundLight
}
