/** The frame the room sees: working it out from the store, and pushing it to the live output. */
import { invoke } from "@tauri-apps/api/core"
import type { BroadcastTheme, VerseRenderData, MediaItem, Slide, CountdownState } from "@/types"
import { notify } from "@/engine/notify"
import { totalClickSteps } from "@/lib/element-builds"
import type { LogoUp } from "@/lib/logo"
import type { HeldFrame } from "@/lib/stage-text"
import { resolveTransition } from "@/lib/transition"
import { slideFrameKeys } from "@/lib/slide-frame"
import { useSettingsStore } from "@/stores/settings-store"
import { BLACK_TRANSITION } from "@/types/transition"
import type { TransitionSpec } from "@/types/transition"
import { hasVerseText, isCleared } from "./on-air"
import type { BroadcastState, ThemeKind } from "./state"

/** The default broadcast theme for a content kind. Scripture is the fallback. */
export function pickThemeForKind(
  themes: BroadcastTheme[],
  scriptureThemeId: string,
  songThemeId: string,
  kind: ThemeKind | null,
): BroadcastTheme {
  const id = kind === "song" ? songThemeId : scriptureThemeId
  return themes.find((t) => t.id === id) ?? themes[0]!
}

/** Whether edits to the open theme show in the room as they are made: it is the one On screen uses. */
export function editsGoLive(
  s: ThemesInUse & Pick<BroadcastState, "draftTheme" | "editingThemeId">,
) {
  return !!s.draftTheme && s.editingThemeId === programThemeId(s)
}

/** The theme On screen uses. */
export function programThemeId(s: Omit<ThemesInUse, "themes">): string {
  return s.programKind === "song" ? s.songThemeId : s.scriptureThemeId
}

type ThemesInUse = Pick<
  BroadcastState,
  "themes" | "scriptureThemeId" | "songThemeId" | "programKind"
>

/** The theme the room draws in: the one On screen uses, with any edits being made to it. */
export function programTheme(
  s: ThemesInUse & Pick<BroadcastState, "draftTheme" | "editingThemeId">,
): BroadcastTheme {
  if (s.draftTheme && editsGoLive(s)) return s.draftTheme
  return pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, s.programKind)
}

/** One frame for the room: what to draw, in which theme, and how it enters. */
interface Frame {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown: CountdownState | null
  /** Clear is on: every output draws the background only. The content stays, for the stage display. */
  cleared: boolean
  /** The logo is up, and this is what it covers. Only the stage display shows it. */
  held?: HeldFrame
  backgroundKey: string
  foregroundKey: string | null
  transition: TransitionSpec
  buildStep: number
}

/** The media last sent to the output, as `id|src`, or null. */
let takenMedia: string | null = null
/** Counts each new clip or image sent to the output. Sent with the frame. */
let mediaTake = 0

/** The seek token the output's player must not apply when it mounts: one a restart has replaced. */
let staleSeek: number | undefined
/** The restart and seek tokens last sent, to spot a restart or a seek. */
let sentRestart: number | undefined
let sentSeek: number | undefined
/**
 * Counts each new take, seek and restart of the live clip. It never goes back
 * down, so the main window can tell an output event sent before the latest
 * one from an event sent after it. A fresh copy of the clip taken in place
 * drops its tokens, which moves neither player, so it does not count.
 */
let mediaRev = 0

/** The take number of the media now on the output. */
export function currentMediaTake(): number {
  return mediaTake
}

/** The playback revision of the media now on the output. */
export function currentMediaRev(): number {
  return mediaRev
}

/** The media as the output gets it, without a seek that no longer counts. */
function outputMedia(media: MediaItem | null): MediaItem | null {
  if (!media || media.seekToken === undefined || media.seekToken !== staleSeek) return media
  return { ...media, seekToken: undefined, seekTime: undefined }
}

/**
 * Counts the pushes, as only the newest one says what the room should see. It
 * starts from the clock, so the room's answer to a frame from before this
 * window reloaded is never taken for an answer to a newer one.
 */
let pushes = Date.now()
let newest: Frame | null = null
/** The room screen missed the newest frame, and the operator has been told. */
let missed = false

/**
 * The newest frame was sent, or it wasn't and the room still sees the one
 * before. Try again sends whatever is newest by the time it is pressed.
 */
function sayWhetherSent(sent: boolean) {
  if (sent && missed) notify.clear("room-push")
  missed = !sent
  if (sent) return
  notify.error("The room screen didn't update", {
    id: "room-push",
    detail:
      "It may still show what was there before. If this comes back, close Hark and open it again.",
    action: { label: "Try again", run: () => newest && void pushToOutput(newest, undefined) },
  })
}

/** Set while steps are made together, with the frame they have reached so far. */
let together: { last: Frame | null } | null = null

/** Make several changes in one go. The room is sent only the frame they end on. */
export function sendTogether(change: () => void) {
  const mine = { last: null as Frame | null }
  together = mine
  try {
    change()
  } finally {
    together = null
    if (mine.last) void pushToOutput(mine.last, undefined)
  }
}

/**
 * Push the live frame (content, transition keys, build cursor) to Rust, which
 * owns it and forwards it to the live-output window. A push with a `cut` is for
 * a window about to show, and its caller says when that fails.
 */
export function pushToOutput(frame: Frame, cut: number | undefined): Promise<boolean> {
  if (together && cut === undefined) {
    together.last = frame
    return Promise.resolve(true)
  }
  const { media } = frame
  const key = media ? `${media.id}|${media.src}` : null
  const newTake = key !== takenMedia
  const seeked = media?.seekToken !== undefined && media.seekToken !== sentSeek
  const restarted = media?.restartToken !== undefined && media.restartToken !== sentRestart
  if (newTake) {
    takenMedia = key
    if (key) mediaTake++
  } else if (media && media.restartToken !== sentRestart) {
    staleSeek = media.seekToken
  }
  sentRestart = media?.restartToken
  sentSeek = media?.seekToken
  if (media?.seekToken !== staleSeek) staleSeek = undefined
  if (media && (newTake || seeked || restarted)) mediaRev++
  const push = ++pushes
  newest = frame
  return invoke("set_live_output", {
    payload: { ...frame, media: outputMedia(media), mediaTake, mediaRev, cut, push },
  })
    .then(
      () => true,
      (e) => {
        console.error("[output] the frame was not sent", e)
        return false
      },
    )
    .then((sent) => {
      if (push === pushes && (sent || cut === undefined)) sayWhetherSent(sent)
      return sent
    })
}

/** The transition a media frame enters with. Media always uses the global default. */
export function mediaTransition(
  globalDefault: TransitionSpec = useSettingsStore.getState().defaultTransition,
): TransitionSpec {
  return resolveTransition({ global: globalDefault })
}

/**
 * Work out the AnimatePresence frame keys (background plus optional
 * foreground) and the resolved transition for the current program. Keys come
 * from content identity, so re-pushing the same content (a live theme edit, a
 * media-settings patch) keeps the keys and does not animate. The background
 * key is the background's identity, so it stays put when only the verse or
 * elements change and nothing flashes. The foreground key is the content's
 * identity, so text and elements animate.
 *
 * Presentation slides take their transition from the slide or its master,
 * verses and songs from the broadcast theme, and everything else from the
 * global default. Media always uses the global default. Black and countdown fade.
 */
function deriveProgramFrame(
  s: BroadcastState,
  theme: BroadcastTheme,
  globalDefault: TransitionSpec,
): { backgroundKey: string; foregroundKey: string | null; transition: TransitionSpec } {
  if (s.programCountdown) {
    return { backgroundKey: "__countdown__", foregroundKey: null, transition: BLACK_TRANSITION }
  }
  if (s.programSlide) {
    return {
      ...slideFrameKeys(s.programSlide),
      transition: resolveTransition({ slide: s.programSlide.transition, global: globalDefault }),
    }
  }
  if (s.programMedia && !hasVerseText(s.program)) {
    return {
      backgroundKey: `media:${s.programMedia.id}`,
      foregroundKey: null,
      transition: mediaTransition(globalDefault),
    }
  }
  if (hasVerseText(s.program)) {
    const sig = `${s.program.reference}|${s.program.segments.map((seg) => seg.text).join("¶")}`
    return {
      backgroundKey: `versebg:${theme.id}:${theme.background.type}`,
      foregroundKey: `verse:${sig}`,
      transition: resolveTransition({ theme: theme.transition, global: globalDefault }),
    }
  }
  return { backgroundKey: "__black__", foregroundKey: null, transition: BLACK_TRANSITION }
}

/** The logo as a frame. Its slide comes with every build shown, as nobody presses through it. */
export function logoFrame({ slides, index, media }: LogoUp) {
  const slide = slides[index] ?? null
  const global = useSettingsStore.getState().defaultTransition
  return {
    media,
    slide,
    ...(slide
      ? slideFrameKeys(slide)
      : { backgroundKey: `media:${media?.id}`, foregroundKey: null }),
    transition: slide
      ? resolveTransition({ slide: slide.transition, global })
      : mediaTransition(global),
    buildStep: totalClickSteps(slide),
  }
}

/** What Blank or Logo is holding. */
export function heldFrame(
  s: Pick<
    BroadcastState,
    "preBlackProgram" | "preBlackMedia" | "preBlackSlide" | "preBlackCountdown"
  >,
): HeldFrame {
  return {
    verse: s.preBlackProgram,
    media: s.preBlackMedia,
    slide: s.preBlackSlide,
    countdown: s.preBlackCountdown,
  }
}

/** What the room sees now, drawn in `theme`: Program, or the logo over it. Clear drops the words layer and leaves the background's key alone. */
export function programFrame(s: BroadcastState, theme: BroadcastTheme): Frame {
  if (s.logoUp) {
    const logo = logoFrame(s.logoUp)
    return { theme, verse: null, countdown: null, cleared: false, held: heldFrame(s), ...logo }
  }
  const cleared = isCleared(s)
  const keys = deriveProgramFrame(s, theme, useSettingsStore.getState().defaultTransition)
  return {
    theme,
    verse: s.program,
    media: s.programMedia,
    slide: s.programSlide,
    countdown: s.programCountdown,
    cleared,
    ...keys,
    foregroundKey: cleared ? null : keys.foregroundKey,
    buildStep: s.programBuildStep,
  }
}
