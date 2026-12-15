import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { isHardwareId } from "@/lib/screens"

/**
 * The names people know their displays by. On Windows the display list names
 * each display by its output, such as `\\.\DISPLAY2`, so the backend reads the
 * monitor's own name, such as `HP M27fw`. Names learned stay known after the
 * display goes, so a lost display keeps its name. Matching still uses the
 * list's names; these are only for showing.
 */
export const useDisplayLabels = create<Record<string, string>>(() => ({}))

/** Windows' name for an output with no monitor name to show. */
const SLOT = /^\\\\\.\\display(\d+)$/i

/** Ask the backend for the monitors' names. Other platforms have none to add. */
export async function loadDisplayLabels(): Promise<void> {
  try {
    const list = await invoke<{ name: string; label: string }[] | null>("display_labels")
    if (!Array.isArray(list) || list.length === 0) return
    const known = { ...useDisplayLabels.getState() }
    for (const { name, label } of list) known[name] = label
    useDisplayLabels.setState(known, true)
  } catch {
    // The list's own names still show, made readable below.
  }
}

/** What to call the display named `name`, or `fallback` when it has no name or only a hardware ID. */
export function displayLabel(name: string | null, fallback: string): string {
  if (!name || isHardwareId(name)) return fallback
  const known = useDisplayLabels.getState()[name]
  if (known) return known
  const slot = SLOT.exec(name)
  return slot ? `Display ${slot[1]}` : name
}
