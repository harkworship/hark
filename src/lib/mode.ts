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

function read(): Mode {
  try {
    return localStorage.getItem(KEY) === "booth" ? "booth" : "light"
  } catch {
    return "light"
  }
}

let mode: Mode = read()
/** Whether the operator has picked a mode since Hark started. */
let picked = false

function paint() {
  document.documentElement.dataset.mode = mode
}

/** Rust colours the window from its copy before the page first paints. */
function leaveCopy() {
  invoke("remember_window_mode", { booth: mode === "booth" }).catch((e: unknown) => {
    console.warn("[mode] the window colour for the next start was not saved", e)
  })
}

/** Call once at startup, in case the boot script could not run. */
export function applyMode() {
  paint()
  // A power cut can lose what the page kept a moment ago, or leave an older
  // mode there. Rust writes its copy at once, so that one has the last word.
  invoke<boolean | null>("was_booth").then(
    (booth) => {
      if (picked) return
      if (booth === null) leaveCopy()
      else setMode(booth ? "booth" : "light")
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
  leaveCopy()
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
