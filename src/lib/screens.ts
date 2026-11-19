import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

/** The two fullscreen windows: the audience output and the stage display. */
export type Screen = "live" | "stage"

export const commands = {
  live: { show: "show_live_output", hide: "hide_live_output", isOpen: "live_output_is_open" },
  stage: {
    show: "show_stage_display",
    hide: "hide_stage_display",
    isOpen: "stage_display_is_open",
  },
} as const

/** A display, in the parts Hark reads from `availableMonitors`. */
export interface Display {
  name: string | null
  position: { x: number; y: number }
  size: { width: number; height: number }
}

/** Where the backend put a screen window it showed. */
export interface Placement {
  /** The chosen display existed. When false, the window went to another one. */
  chosen: boolean
  /** The display the window was put on. */
  display: Display | null
  /** Where that display is in the list now. */
  index: number | null
  /** The display the window reports it is on, read back after the move. Null when not asked for. */
  on: Display | null
  /** A hide came in while it showed, so the window stays hidden. */
  hidden?: boolean
}

/** Sent by the backend after a screen window has really been hidden. */
export const HIDDEN = "screen-hidden"

/**
 * Called from inside a fullscreen window. The backend hides it and then tells
 * the main window, so a failed hide never shows the screen as closed.
 */
export function hideSelf(screen: Screen) {
  void invoke(commands[screen].hide).catch(() => {})
}

/**
 * Follow backend state from a screen window: listen for changes first, then
 * fetch the current value. The fetch only applies if no change arrived in the
 * meantime, so a slow snapshot never overwrites newer content.
 */
export function followState<T>(
  event: string,
  command: string,
  apply: (value: T | null) => void,
): () => void {
  let heard = false
  let disposed = false
  const unlisten = listen<T>(event, (e) => {
    heard = true
    apply(e.payload ?? null)
  })
  unlisten
    .then(() => invoke<T | null>(command))
    .then((value) => {
      if (!heard && !disposed) apply(value ?? null)
    })
    .catch(() => {})
  return () => {
    disposed = true
    void unlisten.then((off) => off()).catch(() => {})
  }
}
