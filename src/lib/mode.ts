import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"

/**
 * Light (grey canvas) or Booth (dark canvas for dim rooms). Cards stay black
 * in both, so the `dark` class on <html> never changes. The mode is a
 * `data-mode` attribute that index.css keys the canvas tokens on.
 * public/mode-boot.js sets it before first paint; this module keeps it.
 */
export type Mode = "light" | "booth"

const KEY = "hark.mode"
const listeners = new Set<() => void>()

function read(): Mode | null {
  try {
    const kept = localStorage.getItem(KEY)
    return kept === "booth" || kept === "light" ? kept : null
  } catch {
    return null
  }
}

const kept = read()
let mode: Mode = kept ?? "light"
/** Whether the mode is the operator's own, not just the one Hark starts in. */
let picked = kept !== null

function paint() {
  document.documentElement.dataset.mode = mode
  // Rust can't read this page's storage, so it keeps a copy to colour the
  // window before it first paints on the next start. It writes only on change.
  invoke("remember_window_mode", { booth: mode === "booth" }).catch((e: unknown) => {
    console.warn("[mode] the window colour for the next start was not saved", e)
  })
}

/** Call once at startup, in case the boot script could not run. */
export function applyMode() {
  if (picked) {
    paint()
    return
  }
  // A power cut can lose what the page kept a moment ago, but not Rust's copy.
  document.documentElement.dataset.mode = mode
  invoke<boolean>("was_booth").then(
    (booth) => {
      if (booth && !picked) setMode("booth")
    },
    (e: unknown) => console.warn("[mode] the mode Hark was left in could not be read", e),
  )
}

export function getMode(): Mode {
  return mode
}

export function setMode(next: Mode) {
  if (next === mode) return
  mode = next
  picked = true
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Storage can be unavailable; the mode still applies for this session.
  }
  paint()
  for (const fn of listeners) fn()
}

export function toggleMode() {
  setMode(mode === "booth" ? "light" : "booth")
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useMode(): Mode {
  return useSyncExternalStore(subscribe, getMode, getMode)
}
