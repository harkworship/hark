import { useSyncExternalStore } from "react"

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

function paint() {
  document.documentElement.dataset.mode = mode
}

/** Call once at startup, in case the boot script could not run. */
export function applyMode() {
  paint()
}

export function getMode(): Mode {
  return mode
}

export function setMode(next: Mode) {
  if (next === mode) return
  mode = next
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
