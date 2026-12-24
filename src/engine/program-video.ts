import {
  comeBack,
  currentMediaRev,
  currentMediaTake,
  mediaTransition,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { scheduleActions } from "@/stores/schedule-store"
import {
  askedPlace,
  atEnd,
  hideUntilPlaced,
  loopFromOut,
  loopFromStart,
  nativeLoop,
  reachedOut,
  startAt,
  syncVideo,
} from "@/lib/media-trim"
import { transitionDurationSeconds } from "@/lib/transition"
import { MEDIA_ENDED, MEDIA_STARTED, type MediaEnded, type MediaStarted } from "@/lib/screens"
import { programEnded, setProgramEnded, setProgress } from "./program-progress"
import { all, on } from "./tauri"
import { mediaStyle } from "@/lib/media-frame"
import { goTo, keepMoving, pause, play, playable } from "@/lib/playable"
import type { MediaItem } from "@/types"
import type { TransitionSpec } from "@/types/transition"

/**
 * The live video in the main window. It plays muted (the output window plays
 * the sound) and is the clock for the media controls' progress bar and the
 * end behavior (hold, next or black).
 *
 * One element lives here for the whole session. The Program monitor shows it
 * by moving it into its own box with {@link mountProgramVideo}. When no
 * monitor is mounted it waits in a hidden holder, because a browser pauses a
 * video that leaves the document. That way a hidden or closed monitor never
 * stops the end behavior.
 *
 * The output window mounts its own player when the new frame enters, which
 * can be seconds after the take. So while the output is open, a new clip waits
 * here on its start frame until the output says its player has started. Both
 * then play from the same point, the start, where Blank left the clip or a
 * seek the operator made while it waited, and end together, so "next" or
 * "black" runs when the room has seen the whole clip. With no output open
 * there is nothing to wait for and the clip plays at once.
 *
 * The output's player can still start after this copy, for example when the
 * output is shown again while its frame was waiting on a fade. Its start event
 * then moves this copy to where the output started. While the output is open,
 * the end behavior waits for the output to say its player reached the end,
 * so a player that buffered on the way still shows the room the whole clip.
 * This copy's own end is the fallback. Neither waits while the operator has
 * the clip paused, and neither runs while the clip loops.
 *
 * Events from the output count only while it is shown, and only for the
 * latest take, seek or restart. A hidden output's player can still finish its
 * transition, and an end sent just before a seek back can land after it.
 */

/**
 * Seconds added to the transition times before a hold stops waiting for the
 * output, in case its start event never comes (for example the clip failed to
 * load there). It covers an older exit of up to 5 s still running, plus load
 * time. It is also how long the end behavior waits for the output's end after
 * this copy has ended.
 */
const HOLD_MARGIN_SECONDS = 10

/** How far this copy may be from where the output started before it follows. */
const DRIFT_SECONDS = 0.5

let video: HTMLVideoElement | null = null
let holder: HTMLDivElement | null = null
let media: MediaItem | null = null
let applied: ReturnType<typeof syncVideo> | null = null
/**
 * Set once the end behavior has run, so it runs once per play-through. A clip
 * that Blank held after that comes back with it still set.
 */
let finished = false
/** The fallback timer for a held clip. Null when not holding. */
let hold: ReturnType<typeof setTimeout> | null = null
/** The fallback timer while this copy has ended and waits for the output's end. */
let ending: ReturnType<typeof setTimeout> | null = null
/**
 * The output's player reached the end while the clip was paused. The output
 * can get there before the pause reaches it. Resume then runs the end
 * behavior, since the player has nothing left to play. A seek or restart
 * clears it.
 */
let endedWhilePaused = false
/**
 * The clip ended, then its out-point moved later. Both players stay stopped
 * at the old out-point, so turning Loop on does not start it and the button
 * keeps offering Play again.
 */
let stoppedShort = false

/** The clip has more to play, so nothing holds from an end before now. */
function goesOn() {
  finished = false
  endedWhilePaused = false
  stoppedShort = false
  setProgramEnded(false)
}

function endHold() {
  if (hold !== null) clearTimeout(hold)
  hold = null
}

function endEnding() {
  if (ending !== null) clearTimeout(ending)
  ending = null
}

/** Stop holding and play the clip if the controls say so. */
function release() {
  if (hold === null) return
  endHold()
  if (video && media) sync(video, media)
}

/** True when an event is from the shown output's player for this take of this clip. */
function fromOutput(id: string, take: number): boolean {
  return media?.id === id && take === currentMediaTake() && useOutputStore.getState().outputOpen
}

/**
 * The output's player for this take of this clip has started. If this copy
 * was already playing, the output started late, so go to where it started.
 * A start from before the latest seek or restart still ends the hold, but
 * where it started is out of date.
 */
function onOutputStarted({ id, take, rev, at }: MediaStarted) {
  if (!fromOutput(id, take)) return
  if (hold !== null) return release()
  if (rev !== currentMediaRev()) return
  if (!video || !media || Math.abs(video.currentTime - at) <= DRIFT_SECONDS) return
  goTo(video, at)
  if (!media.paused) play(video)
}

/**
 * The output's player played this take of this clip to its end. While the
 * clip is paused, the end waits for the operator to resume.
 */
function onOutputEnded({ id, take, rev }: MediaEnded) {
  if (!fromOutput(id, take) || rev !== currentMediaRev()) return
  if (media?.paused) {
    endedWhilePaused = true
    return
  }
  endEnding()
  runOnEnd()
}

/** While holding, the clip stays paused whatever the controls say. */
function sync(v: HTMLVideoElement, next: MediaItem) {
  applied = syncVideo(v, hold === null ? next : { ...next, paused: true }, applied, false)
}

/** The longest a new clip waits for the output's start event. */
function holdCeilingSeconds(outgoing: TransitionSpec | null): number {
  const exit = outgoing ? transitionDurationSeconds(outgoing) : 0
  return exit + transitionDurationSeconds(mediaTransition()) + HOLD_MARGIN_SECONDS
}

/** Runs once per play-through. A clip the operator set to loop never ends. */
function runOnEnd() {
  if (finished || !media || media.loop) return
  finished = true
  setProgramEnded(true)
  switch (media.onEnd) {
    case "next":
      scheduleActions.liveNextItem()
      break
    case "black":
      useBroadcastStore.getState().clearProgram()
      break
    default:
      break // "hold" leaves the last frame on screen
  }
}

/**
 * This copy reached the end. With the output open, wait for the output's end,
 * which can come later if its player started late or buffered. A paused clip
 * has not ended: the end behavior waits until it plays to the end.
 */
function reachEnd() {
  if (finished || !media || media.paused || ending !== null) return
  if (!useOutputStore.getState().outputOpen) return runOnEnd()
  ending = setTimeout(() => {
    ending = null
    runOnEnd()
  }, HOLD_MARGIN_SECONDS * 1000)
}

function onTimeUpdate() {
  const v = video
  if (!v || !media) return
  if (reachedOut(v, media)) {
    if (media.loop) loopFromOut(v, media)
    else {
      pause(v)
      reachEnd()
    }
  }
  if (!media) return
  setProgress({
    currentTime: v.currentTime,
    duration: Number.isFinite(v.duration) ? v.duration : 0,
  })
}

/** A clip trimmed only at the start plays to its real end, then wraps. */
function onEnded() {
  if (video && media && loopFromStart(video, media)) return
  reachEnd()
}

function onLoadedMetadata() {
  if (video && media) startAt(video, media)
}

/**
 * Where the clip is, in seconds, for Blank to bring it back to. Until this
 * copy has loaded, that is where a seek asked it to be.
 */
function place(v: HTMLVideoElement, m: MediaItem): number | null {
  if (v.duration > 0) return Math.min(v.currentTime, m.outPoint ?? Infinity)
  return askedPlace(m) ?? null
}

/**
 * Send the room the live clip with the place it has reached, before the room's
 * page starts again. That page plays the clip from the frame it finds.
 */
export async function keepClipPlace(): Promise<void> {
  if (!video || !media) return
  const programMedia = comeBack(media, place(video, media), programEnded())
  useBroadcastStore.setState({ programMedia })
  await useBroadcastStore.getState().syncProgramToOutput()
}

/**
 * A seek or restart back before the end lets the end behavior run again.
 * This copy pauses itself at its end, so it plays again if the operator has
 * not paused the clip and it is not holding for the output. The seek that
 * puts a clip back on its last frame after Blank is not one of those.
 */
function onSeeking() {
  if (finished && media?.ended) return
  goesOn()
  endEnding()
  if (video?.paused && media && !media.paused && hold === null) {
    play(video)
  }
}

function apply(next: MediaItem | null, outgoing: TransitionSpec | null = null) {
  const v = video
  if (!v) return
  if (!next || next.kind !== "video") {
    endHold()
    endEnding()
    goesOn()
    if (media) {
      pause(v)
      v.removeAttribute("src")
      v.load()
    }
    media = null
    applied = null
    setProgress({ currentTime: 0, duration: 0 })
    return
  }
  const resumed = !!media?.paused && !next.paused
  if (!media || media.id !== next.id || media.src !== next.src) {
    endHold()
    endEnding()
    goesOn()
    v.src = playable(next.src)
    applied = null
    finished = !!next.ended
    setProgramEnded(finished)
    setProgress({ currentTime: 0, duration: 0 })
    // One that comes back ended stands still, so there is no start to wait for.
    if (useOutputStore.getState().outputOpen && !next.ended) {
      hold = setTimeout(release, holdCeilingSeconds(outgoing) * 1000)
    }
  }
  const jumped =
    !next.ended &&
    (moved(next.seekToken, media?.seekToken) || moved(next.restartToken, media?.restartToken))
  // `seeking` has not fired yet, and on a clip that has not loaded it never
  // does. The button offers Pause again at once, since the clip plays from there.
  if (jumped) goesOn()
  // The out-point moved later or went away. A player stopped at the old one
  // has more to play, so an end from there no longer holds.
  const extended = (next.outPoint ?? Infinity) > (media?.outPoint ?? Infinity)
  const setGoing = !!media?.ended && !next.ended
  media = next
  if (extended && !atEnd(v, next)) {
    endedWhilePaused = false
    finished = false
    // A clip whose end behavior already ran stays on its frame, so the
    // button keeps offering Play again.
    if (programEnded()) stoppedShort = true
    // This copy stopped at the old out-point to wait for the output's end,
    // and the output plays on. Play on with it.
    if (ending !== null) {
      endEnding()
      if (!next.paused && hold === null) play(v)
    }
  }
  if (next.paused || next.loop) endEnding()
  // A looping clip never ends, so it plays on from wherever the players are. One
  // that stopped short stays stopped, unless Blank had paused it there.
  if (next.loop && (!stoppedShort || setGoing)) {
    finished = false
    stoppedShort = false
    setProgramEnded(false)
  }
  v.loop = nativeLoop(next)
  Object.assign(v.style, mediaStyle(next))
  sync(v, next)
  // Loop is on while this copy sits at its end. The output's player wraps
  // from its end too, so wrap this copy and the monitor follows the room.
  if (!next.paused && hold === null && atEnd(v, next)) loopFromStart(v, next)
  if (!resumed) return
  // The players do not start a clip that played to its end again. So an end
  // that came while paused runs the end behavior now, once this store update
  // has reached every listener. This copy at its end waits for the output's.
  if (endedWhilePaused) {
    endedWhilePaused = false
    queueMicrotask(() => {
      if (media !== next) return
      endEnding()
      runOnEnd()
    })
  } else if (!jumped && !next.loop && atEnd(v, next)) reachEnd()
}

/**
 * Show put the clip that is on screen up again. One that had played to its end
 * plays again from the start, and one still going is left alone. It waits until
 * the store update that showed it has reached every listener.
 */
function playAgain(shown: MediaItem) {
  queueMicrotask(() => {
    const { programMedia, setProgramMedia } = useBroadcastStore.getState()
    if (programMedia === shown) setProgramMedia({ restartToken: 1 })
  })
}

/** True when a seek or restart token is new. A fresh copy of the clip drops them, which moves nothing. */
function moved(token: number | undefined, prev: number | undefined): boolean {
  return token !== undefined && token !== prev
}

/** Start following the live media. Returns the disposer. */
export function startProgramVideo(): () => void {
  holder = document.createElement("div")
  holder.setAttribute("aria-hidden", "true")
  holder.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden"
  document.body.appendChild(holder)

  video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  video.style.cssText = "display:block;width:100%;height:100%"
  video.addEventListener("timeupdate", onTimeUpdate)
  video.addEventListener("loadstart", () => video && media && hideUntilPlaced(video, media))
  video.addEventListener("loadedmetadata", onLoadedMetadata)
  video.addEventListener("seeking", onSeeking)
  video.addEventListener("ended", onEnded)
  video.addEventListener("playing", () => video && keepMoving(video))
  holder.appendChild(video)

  apply(useBroadcastStore.getState().programMedia)
  const unsubscribe = all([
    useBroadcastStore.subscribe((s, prev) => {
      const shown = s.programRev !== prev.programRev ? s.programMedia : null
      if (shown && shown.id === media?.id && shown.src === media.src && programEnded())
        playAgain(shown)
      if (s.programMedia === prev.programMedia) return
      if (video && media && !s.programMedia && s.preBlackMedia) {
        useBroadcastStore.setState({
          preBlackAt: place(video, media),
          preBlackEnded: programEnded(),
        })
      }
      apply(s.programMedia, prev.programTransition)
    }),
    // A closed output will never start or end the clip.
    useOutputStore.subscribe((s) => {
      if (s.outputOpen) return
      release()
      if (ending !== null) {
        endEnding()
        runOnEnd()
      }
    }),
    on<MediaStarted>(MEDIA_STARTED, onOutputStarted),
    on<MediaEnded>(MEDIA_ENDED, onOutputEnded),
  ])

  return () => {
    unsubscribe()
    apply(null)
    video?.remove()
    holder?.remove()
    video = null
    holder = null
  }
}

/**
 * Ref callback for the Program monitor's video box. Moves the live video in
 * and hands it back to the hidden holder on unmount. Moving it within the
 * document keeps it playing.
 */
export function mountProgramVideo(box: HTMLElement | null): (() => void) | undefined {
  const v = video
  if (!box || !v) return
  box.appendChild(v)
  return () => {
    if (v.parentElement === box && holder) holder.appendChild(v)
  }
}
