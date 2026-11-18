import { invoke } from "@tauri-apps/api/core"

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
 * Called from inside a fullscreen window. The backend hides it and then tells
 * the main window, so a failed hide never shows the screen as closed.
 */
export function hideSelf(screen: Screen) {
  void invoke(commands[screen].hide).catch(() => {})
}
