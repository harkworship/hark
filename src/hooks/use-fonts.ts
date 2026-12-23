import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { KIT_FONT_FAMILIES } from "@/lib/kit-faces"

/** Common fonts pinned to the top of the picker (with CSS fallbacks). */
const CURATED = [
  ...KIT_FONT_FAMILIES,
  "Inter, sans-serif",
  "Geist Variable",
  "Georgia, serif",
  "Arial, sans-serif",
  "Times New Roman, serif",
  "Courier New, monospace",
]

const NONE: string[] = []
let cache: string[] | null = null
let inflight: Promise<string[]> | null = null
const listeners = new Set<() => void>()

async function loadSystemFonts(): Promise<string[]> {
  if (cache) return cache
  if (!inflight) {
    inflight = invoke<string[]>("list_system_fonts")
      .then((f) => {
        cache = f
        for (const l of listeners) l()
        return f
      })
      .catch((e) => {
        console.error("[fonts] the installed fonts were not listed", e)
        inflight = null
        return []
      })
  }
  return inflight
}

/** The first reader starts the load. After a failed one the next reader tries again. */
function subscribe(listener: () => void) {
  listeners.add(listener)
  void loadSystemFonts()
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Curated fonts followed by every font family installed on the machine
 * (enumerated by the Rust `list_system_fonts` command). Family names render
 * directly because the OS exposes installed fonts to the webview.
 */
export function useFonts(): string[] {
  const system = useSyncExternalStore(
    subscribe,
    () => cache ?? NONE,
    () => NONE,
  )
  return [...CURATED, ...system.filter((f) => !CURATED.includes(f))]
}
