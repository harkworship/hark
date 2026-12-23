/** Whether the keys are labelled the Mac way. */
export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

/** The command key as a Mac or a PC labels it. */
export const MOD = IS_MAC ? "⌘" : "Ctrl "

/** The option key as a Mac or a PC labels it. */
export const ALT = IS_MAC ? "⌥" : "Alt "

/** The shift key as a Mac or a PC labels it. */
export const SHIFT = IS_MAC ? "⇧" : "Shift "

export interface Shortcut {
  label: string
  /** The keys, then other keys that do the same. */
  keys: string
  also?: string
}
