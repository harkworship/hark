import { mediaTransition, useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import {
  loopFromStart,
  nativeLoop,
  reachedOut,
  seekToStart,
  syncVideo,
  trimStart,
} from "@/lib/media-trim"
import { transitionDurationSeconds } from "@/lib/transition"
import { setProgress } from "./program-progress"
import { objectFitOf } from "@/types/media"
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
 * The output window mounts its own player only when the new frame enters,
 * which with a fade is after the old frame has faded out. So a new clip waits
 * here on its start frame until the incoming transition has finished. The room
 * then sees the whole clip before "next" or "black" runs.
 */

let video: HTMLVideoElement | null = null
let holder: HTMLDivElement | null = null
let media: MediaItem | null = null
let applied: ReturnType<typeof syncVideo> | null = null
/** Set once the end behavior has run, so it runs once per play-through. */
let finished = false
/** Releases a new clip once the output has shown it. Null when not holding. */
let hold: ReturnType<typeof setTimeout> | null = null

function endHold() {
  if (hold !== null) clearTimeout(hold)
  hold = null
}

/** While holding, the clip stays paused whatever the controls say. */
function sync(v: HTMLVideoElement, next: MediaItem) {
  applied = syncVideo(v, hold === null ? next : { ...next, paused: true }, applied, false)
}

/**
 * Seconds until the output has finished bringing in a new frame: the old
 * frame's exit, then the media frame's enter. A fade runs them one after the
 * other. Other transitions overlap, so this is an upper bound for them.
 */
function holdSeconds(outgoing: TransitionSpec): number {
  return transitionDurationSeconds(outgoing) + transitionDurationSeconds(mediaTransition())
}

function runOnEnd() {
  if (finished || !media) return
  finished = true
  switch (media.onEnd) {
    case "next":
      scheduleActions.liveAdvance(1)
      break
    case "black":
      useBroadcastStore.getState().clearProgram()
      break
    default:
      break // "hold" leaves the last frame on screen
  }
}

function onTimeUpdate() {
  const v = video
  if (!v || !media) return
  if (reachedOut(v, media)) {
    if (media.loop) v.currentTime = trimStart(media)
    else {
      v.pause()
      runOnEnd()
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
  runOnEnd()
}

function onLoadedMetadata() {
  if (video && media) seekToStart(video, media)
}

/** A seek or restart back before the end lets the end behavior run again. */
function onSeeking() {
  finished = false
}

function apply(next: MediaItem | null, outgoing: TransitionSpec | null = null) {
  const v = video
  if (!v) return
  if (!next || next.kind !== "video") {
    endHold()
    if (media) {
      v.pause()
      v.removeAttribute("src")
      v.load()
    }
    media = null
    applied = null
    finished = false
    setProgress({ currentTime: 0, duration: 0 })
    return
  }
  if (!media || media.id !== next.id || media.src !== next.src) {
    endHold()
    v.src = next.src
    applied = null
    finished = false
    setProgress({ currentTime: 0, duration: 0 })
    const wait = outgoing ? holdSeconds(outgoing) : 0
    if (wait > 0) {
      hold = setTimeout(() => {
        hold = null
        if (video && media) sync(video, media)
      }, wait * 1000)
    }
  }
  media = next
  v.loop = nativeLoop(next)
  v.style.objectFit = objectFitOf(next.fit)
  sync(v, next)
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
  video.addEventListener("loadedmetadata", onLoadedMetadata)
  video.addEventListener("seeking", onSeeking)
  video.addEventListener("ended", onEnded)
  holder.appendChild(video)

  apply(useBroadcastStore.getState().programMedia)
  const unsubscribe = useBroadcastStore.subscribe((s, prev) => {
    if (s.programMedia !== prev.programMedia) apply(s.programMedia, prev.programTransition)
  })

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
