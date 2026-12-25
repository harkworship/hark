import { invoke } from "@tauri-apps/api/core"
import { emit, listen } from "@tauri-apps/api/event"
import { failureReporter } from "@/engine/tauri"

/** The two fullscreen windows: the audience output and the stage display. */
export type Screen = "live" | "stage"

export const commands = {
  live: {
    show: "show_live_output",
    hide: "hide_live_output",
    isOpen: "live_output_is_open",
    shownOn: "live_output_shown_on",
    follow: "live_output_follow",
  },
  stage: {
    show: "show_stage_display",
    hide: "hide_stage_display",
    isOpen: "stage_display_is_open",
    shownOn: "stage_display_shown_on",
    follow: "stage_display_follow",
  },
} as const

/** A display, in the parts Hark reads from `availableMonitors`. */
export interface Display {
  name: string | null
  position: { x: number; y: number }
  size: { width: number; height: number }
  /**
   * Set on a saved pick: no other display had its name when it was picked,
   * and the name is the display's own. Only then may the name find it after
   * it moves. Cleared once the screen watch sees a second display with that
   * name. Missing in settings saved before this was kept.
   */
  nameUnique?: boolean
}

/** How Windows names a display output. Any monitor on that output gets it. */
const SLOT_PREFIX = "\\\\.\\display"

/**
 * How X11 names a display output, such as `HDMI-1`, `eDP1`, `HDMI-A-0`,
 * `USB-C-0`, `DP-1.2` or `DUMMY0`: words of letters joined by `-`, maybe a
 * `-`, then numbers joined by `.` or `-`. Or `default`. GDK gives it as the
 * model. A model name such as `DELL U2415` has a space, so it is not one.
 * The backend's `is_connector` uses the same rule.
 */
const CONNECTOR = /^(?:[a-z]+(?:-[a-z]+)*-?\d+(?:[.-]\d+)*|default)$/i

/**
 * Whether a display's name belongs to it rather than to the output it is
 * plugged into. On Windows, tao names a display by its output, such as
 * `\\.\DISPLAY2`. On X11, GDK gives the XRandR output name, such as `HDMI-1`,
 * or `screen` without XRandR. Whatever display is plugged in there gets that
 * name, so neither is the display's own. On macOS and Wayland the name comes
 * from the display's model, which two of a kind share. The backend's
 * `is_own_name` uses the same rule.
 */
export function isOwnName(name: string | null): name is string {
  return (
    name !== null &&
    !name.toLowerCase().startsWith(SLOT_PREFIX) &&
    name.toLowerCase() !== "screen" &&
    !CONNECTOR.test(name)
  )
}

/** Whether a display name is a bare hex hardware ID such as `0x1394`. */
export function isHardwareId(name: string | null | undefined): boolean {
  return !!name && /^0x[0-9a-f]+$/i.test(name)
}

/** Whether `m` has a name of its own that no other display in `list` has. */
export function nameIsOwn(list: Display[], m: Display): boolean {
  return isOwnName(m.name) && list.filter((o) => o.name === m.name).length === 1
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
  /** The window is still being read back. Ask where it was shown to hear how that ended. */
  checking?: boolean
  /** A hide came in while it showed, so the window stays hidden. */
  hidden?: boolean
}

/** Sent by the backend after a screen window has really been hidden. */
export const HIDDEN = "screen-hidden"

/**
 * Sent by the room window once it has put up a frame pushed with a `cut`,
 * with that cut. The old frame is gone from the window by then.
 */
export const FRAME_APPLIED = "live-output-applied"

/**
 * Sent by the room window a second after a frame came, with the number of the
 * newest one (`LivePayload.push`). By then the frame before it has left, and a
 * page that locked up on the way sends nothing.
 */
export const ROOM_ANSWERED = "live-output-answered"

/** How long after a frame the room window answers. */
const ANSWER_AFTER_MS = 1000

/** Answers each new frame in the room window, once a second at most while they keep coming. */
export function answerFrames(): (push: number | undefined) => void {
  let newest: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  return (push) => {
    if (push === undefined || push === newest) return
    newest = push
    timer ??= setTimeout(() => {
      timer = undefined
      void emit(ROOM_ANSWERED, newest).catch(() => {})
    }, ANSWER_AFTER_MS)
  }
}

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
 * Sent by a screen window that couldn't read or draw what it should show
 * (`content`), couldn't load or play a file in it (`media`) or the picture of
 * its theme (`theme`), couldn't give NDI its picture (`ndi`), or stayed up
 * after Esc (`hide`). The room must never see an error, so the main window
 * tells the operator.
 */
export const SCREEN_TROUBLE = "screen-trouble"

export interface ScreenTrouble {
  screen: Screen
  what: "content" | "media" | "theme" | "ndi" | "hide"
}

/** Called from inside a fullscreen window, to have the main window say what went wrong. */
export function tellOperator(trouble: ScreenTrouble, error: unknown) {
  console.error(`[screens] ${trouble.screen} ${trouble.what}`, error)
  void emit<ScreenTrouble>(SCREEN_TROUBLE, trouble).catch(() => {})
}

/**
 * Runs the drawing a screen window does only for NDI. When that fails, the
 * stream is behind and the screen is not, so that is what the operator hears,
 * once until it works again or `feedStarted`: with no feed the main window
 * doesn't pass it on. With no feed there is nobody to draw for, so what draws
 * asks `feedOn` first.
 */
export function ndiDrawing(screen: Screen) {
  let told = false
  let on = false
  return {
    feedOn: () => on,
    run: (draw: () => void) => {
      try {
        draw()
        told = false
      } catch (e) {
        if (!told) tellOperator({ screen, what: "ndi" }, e)
        told = true
      }
    },
    feedStarted: () => {
      on = true
      told = false
    },
    feedStopped: () => {
      on = false
    },
  }
}

/** How long a window that can't hear changes waits between asking for them. */
export const ASK_MS = 1000

/** For a window that can't hear changes: ask now, and again and again until the disposer runs. */
export function keepAsking(ask: () => Promise<void>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let on = true
  const next = async () => {
    await ask().catch((e: unknown) => console.error("[screens] could not ask", e))
    if (on) timer = setTimeout(next, ASK_MS)
  }
  void next()
  return () => {
    on = false
    clearTimeout(timer)
  }
}

/**
 * Called from inside a fullscreen window. The backend hides it and then tells
 * the main window, so a failed hide never shows the screen as closed.
 */
export function hideSelf(screen: Screen) {
  void invoke(commands[screen].hide).catch((e: unknown) =>
    tellOperator({ screen, what: "hide" }, e),
  )
}

/**
 * Follow backend state from a screen window: listen for changes first, then
 * fetch the current value. The fetch only applies if no change arrived in the
 * meantime, so a slow snapshot never overwrites newer content. A window that
 * can't listen keeps asking instead. A fetch that fails is tried once more
 * before it is reported. A value that `apply` can't put up is reported too.
 * While asking, both are reported once until they work again.
 */
export function followState<T>(
  event: string,
  command: string,
  apply: (value: T | null, changed: boolean) => void,
): () => void {
  let heard = false
  let disposed = false
  let told = false
  let stopAsking = () => {}
  const report = failureReporter()
  const failed = (what: string, e: unknown) => {
    if (!told) report(what, e)
    told = true
  }
  /** Whether `apply` took it. */
  const put = (value: T | null, changed: boolean) => {
    try {
      apply(value, changed)
      told = false
      return true
    } catch (e) {
      failed(`show ${event}`, e)
      return false
    }
  }
  const unlisten = listen<T>(event, (e) => {
    heard = true
    told = false
    put(e.payload ?? null, true)
  })
  /** Hand what the backend has now to `take`, unless a change brought it first. */
  const read = async (take: (value: T | null) => unknown, tries = 2): Promise<void> => {
    let value: T | null
    try {
      value = await invoke<T | null>(command)
    } catch (e) {
      // A change that came in meanwhile brought everything, so nothing is missing.
      if (heard || disposed) return
      if (tries > 1) return read(take, tries - 1)
      return failed(`read ${command}`, e)
    }
    if (heard || disposed) return
    take(value ?? null)
  }
  /** Read over and over, and put up only what is new. */
  const ask = () => {
    if (disposed) return
    let last: string | undefined
    stopAsking = keepAsking(() =>
      read((value) => {
        const now = JSON.stringify(value)
        if (now === last) told = false
        else if (put(value, last !== undefined)) last = now
      }),
    )
  }
  unlisten.then(() => read((value) => put(value, false)), ask)
  return () => {
    disposed = true
    stopAsking()
    void unlisten.then((off) => off()).catch(() => {})
  }
}
