import { setupShowing, useSetup } from "@/engine/first-launch"
import { useTour } from "@/engine/tour"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * True while the setup screens cover the window. The dashboard puts the top
 * bar and the desk out of reach while they do, so Tab can't leave the screens.
 */
export function useSetupCovers(): boolean {
  useSettingsStore((s) => s.setupDone)
  useSetup((s) => s.hidden)
  useSetup((s) => s.finished)
  useSetup((s) => s.running)
  const touring = useTour((s) => s.steps !== null)
  return !touring && setupShowing()
}
