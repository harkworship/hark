import { invoke } from "@tauri-apps/api/core"
import { emit } from "@tauri-apps/api/event"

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

export const HIDDEN = "screen-hidden"

/**
 * Called from inside a fullscreen window. Hides it and tells the main window,
 * which would otherwise still show it as open.
 */
export function hideSelf(screen: Screen) {
  void emit(HIDDEN, screen).catch(() => {})
  void invoke(commands[screen].hide).catch(() => {})
}
