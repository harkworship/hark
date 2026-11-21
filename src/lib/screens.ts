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

/** Sent by the backend after a screen window has really been hidden. */
export const HIDDEN = "screen-hidden"

/**
 * Sent by the output window when its player for a clip starts playing. `take`
 * is the number the main window sent with that clip's frame, so the main
 * window can ignore a late event from an earlier take. `rev` is the playback
 * revision the player had applied (see `currentMediaRev`), so the main window
 * can ignore an event sent before a seek or restart it has since made.
 */
export const MEDIA_STARTED = "output-media-started"

export interface MediaStarted {
  id: string
  take: number
  /** Where the output's player started, in seconds. */
  at: number
  rev: number
}

/**
 * Sent by the output window when its player plays a clip to the end (or its
 * out point) without looping. The main window runs the clip's end behavior
 * then, since that is when the room has seen the end.
 */
export const MEDIA_ENDED = "output-media-ended"

export interface MediaEnded {
  id: string
  take: number
  /** The playback revision the player had applied, as for {@link MediaStarted}. */
  rev: number
}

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
