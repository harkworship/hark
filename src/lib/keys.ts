/** Whether the keys are labelled the Mac way. */
export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

/** The command key as a Mac or a PC labels it. */
export const MOD = IS_MAC ? "⌘" : "Ctrl "

/** The option key as a Mac or a PC labels it. */
export const ALT = IS_MAC ? "⌥" : "Alt "

/** The shift key as a Mac or a PC labels it. */
export const SHIFT = IS_MAC ? "⇧" : "Shift "

/**
 * Whether a key event is for Tab. WebKitGTK calls the key of Shift+Tab
 * "Unidentified", so the code counts too.
 */
export const isTab = (e: { key: string; code?: string }): boolean =>
  e.key === "Tab" || e.code === "Tab"

/**
 * Whether a key event is for a letter. The letter the key types counts, so
 * Ctrl+Y is where a German keyboard has its Y. A keyboard that types no Latin
 * letters goes by where the key is.
 */
export function isLetterKey(e: { key: string; code?: string }, letter: string): boolean {
  const typed = e.key.toLowerCase()
  return /^[a-z]$/.test(typed) ? typed === letter : e.code === `Key${letter.toUpperCase()}`
}

export interface Shortcut {
  label: string
  /** The keys, then other keys that do the same. */
  keys: string
  also?: string
}
