/** The command key as a Mac or a PC labels it. */
export const MOD =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl "

/** The option key as a Mac or a PC labels it. */
export const ALT =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌥" : "Alt "

export interface Shortcut {
  label: string
  /** The keys, then other keys that do the same. */
  keys: string
  also?: string
}

/** Every key Hark listens for, as the ? overlay and Settings > Help list them. */
export const SHORTCUTS: Shortcut[] = [
  { label: "Show Preview on screen", keys: "Space", also: "Enter" },
  { label: "Show what Hark just heard", keys: "Shift+Enter" },
  { label: "Step through the schedule", keys: "← / →" },
  { label: "Step slides in Preview", keys: "↑ / ↓" },
  { label: "Step slides on screen", keys: "PgUp / PgDn" },
  { label: "First or last slide on screen", keys: "Home / End" },
  { label: "Blank screen", keys: "B" },
  { label: "Find a song, verse, media or slides", keys: `${MOD}K` },
  { label: "Open the library of songs, media and slides", keys: `${MOD}L` },
  { label: "Go to a desk", keys: `${ALT}1 to ${ALT}9` },
  { label: "Edit the desk, or save the edit", keys: `${ALT}E` },
  { label: "Drop desk changes while editing", keys: "Esc" },
  { label: "Show these shortcuts", keys: "?" },
]
