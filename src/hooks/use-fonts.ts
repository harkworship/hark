import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"

/** Common fonts pinned to the top of the picker (with CSS fallbacks). */
const CURATED = [
  "Inter, sans-serif",
  "Geist Variable",
  "Georgia, serif",
  "Arial, sans-serif",
  "Times New Roman, serif",
  "Courier New, monospace",
]

let cache: string[] | null = null
let inflight: Promise<string[]> | null = null

async function loadSystemFonts(): Promise<string[]> {
  if (cache) return cache
  if (!inflight) {
    inflight = invoke<string[]>("list_system_fonts")
      .then((f) => {
        cache = f
        return f
      })
      .catch(() => [])
  }
  return inflight
}

/**
 * Curated fonts followed by every font family installed on the machine
 * (enumerated by the Rust `list_system_fonts` command). Family names render
 * directly because the OS exposes installed fonts to the webview.
 */
export function useFonts(): string[] {
  const [system, setSystem] = useState<string[]>(cache ?? [])
  useEffect(() => {
    let alive = true
    void loadSystemFonts().then((f) => {
      if (alive) setSystem(f)
    })
    return () => {
      alive = false
    }
  }, [])
  return [...CURATED, ...system.filter((f) => !CURATED.includes(f))]
}
