import { act } from "react"
import { useSettingsDialogStore } from "@/lib/settings-dialog"

/**
 * Settings loads its sections the first time it opens. Call this with
 * SettingsDialog mounted, and from then on they show as soon as it opens.
 */
export async function loadSettingsSections(): Promise<void> {
  await act(async () => {
    useSettingsDialogStore.getState().openSettings("help")
    await import("@/components/settings/settings-body")
  })
  await act(() => new Promise<void>((r) => setTimeout(r, 0)))
  act(() => useSettingsDialogStore.getState().closeSettings())
  await act(() => new Promise<void>((r) => setTimeout(r, 0)))
}
