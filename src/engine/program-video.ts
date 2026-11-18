import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import {
  loopFromStart,
  nativeLoop,
  reachedOut,
  seekToStart,
  syncVideo,
  trimStart,
} from "@/lib/media-trim"
import { setProgress } from "./program-progress"
import { objectFitOf } from "@/types/media"
import type { MediaItem } from "@/types"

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
 */

let video: HTMLVideoElement | null = null
let holder: HTMLDivElement | null = null
let media: MediaItem | null = null
let applied: ReturnType<typeof syncVideo> | null = null
/** Set once the end behavior has run, so it runs once per play-through. */
let finished = false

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

function apply(next: MediaItem | null) {
  const v = video
  if (!v) return
  if (!next || next.kind !== "video") {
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
    v.src = next.src
    applied = null
    finished = false
    setProgress({ currentTime: 0, duration: 0 })
  }
  media = next
  v.loop = nativeLoop(next)
  v.style.objectFit = objectFitOf(next.fit)
  applied = syncVideo(v, next, applied, false)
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
    if (s.programMedia !== prev.programMedia) apply(s.programMedia)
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
