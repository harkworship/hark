import { useRef, useEffect, type ReactNode } from "react"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { CountdownView } from "@/components/broadcast/countdown-view"
import {
  LayeredTransition,
  BackgroundMotionLayer,
} from "@/components/broadcast/transition-compositor"
import type { BroadcastTheme, VerseRenderData, MediaItem, Slide, CountdownState } from "@/types"
import type { TransitionSpec } from "@/types/transition"
import { objectFitOf } from "@/types/media"
import { nativeLoop, reachedOut, seekToStart, trimStart } from "@/lib/media-trim"
import { buildStartDelaySeconds } from "@/lib/transition"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import { cn } from "@/lib/utils"

interface StagePreviewProps {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown?: CountdownState | null
  /**
   * When true (the live Program monitor), this video reports its playback
   * position to the store and runs the on-end behavior. Off for the Preview
   * monitor, which is just a silent thumbnail.
   */
  reportProgress?: boolean
  /**
   * When provided (the Program monitor), frames crossfade/animate to mirror the
   * live output — the background leads the foreground. Absent for the Preview
   * monitor, which swaps instantly.
   */
  transition?: TransitionSpec
  backgroundKey?: string
  foregroundKey?: string | null
  /** Click-to-build cursor for the live slide (Program monitor mirror). */
  buildStep?: number
  className?: string
}

/**
 * A 16:9 preview of one live stage (Preview or Program). Renders an image/video
 * when a media layer is present, otherwise the themed verse canvas. Mirrors how
 * the fullscreen output picks between the two (see `live-output-view`). The
 * Program monitor additionally animates between frames via {@link LayeredTransition}.
 */
export function StagePreview({
  theme,
  verse,
  media,
  slide,
  countdown,
  reportProgress,
  transition,
  backgroundKey,
  foregroundKey,
  buildStep,
  className,
}: StagePreviewProps) {
  // ── Program monitor: mirror the live output's transitions. ──
  if (transition && backgroundKey) {
    const frame = stageFrame({
      theme,
      verse,
      media,
      slide,
      countdown,
      reportProgress,
      transition,
      buildStep,
    })
    return (
      <div
        className={cn(
          "relative aspect-video w-full overflow-hidden rounded-md bg-black",
          className,
        )}
      >
        <LayeredTransition
          transition={transition}
          backgroundKey={backgroundKey}
          background={frame.background}
          foregroundKey={foregroundKey}
          foreground={frame.foreground}
        />
      </div>
    )
  }

  // ── Preview monitor (and any non-animated use): instant swap, original layout. ──
  if (countdown) {
    return (
      <div className={cn("aspect-video w-full overflow-hidden rounded-md bg-black", className)}>
        <CountdownView
          countdown={countdown}
          theme={theme}
          onReachZero={
            reportProgress && countdown.onZero === "black"
              ? () => useBroadcastStore.getState().stopCountdown()
              : undefined
          }
          className="h-full w-full"
        />
      </div>
    )
  }

  if (slide) {
    return (
      <div
        className={cn(
          "aspect-video w-full overflow-hidden rounded-md bg-black",
          className,
        )}
      >
        <ScaledSlideView slide={slide} />
      </div>
    )
  }

  if (media) {
    return (
      <div
        className={cn(
          "flex aspect-video w-full items-center justify-center overflow-hidden rounded-md bg-black",
          className,
        )}
      >
        {media.kind === "image" ? (
          <img
            src={media.src}
            alt={media.name}
            className="h-full w-full"
            style={{ objectFit: objectFitOf(media.fit) }}
          />
        ) : (
          <PreviewVideo media={media} reportProgress={reportProgress} />
        )}
      </div>
    )
  }

  return <CanvasVerse theme={theme} verse={verse} className={className} />
}

/**
 * The inner content of a stage split into background + foreground layers (each
 * filling an absolute container), for the {@link LayeredTransition}. Mirrors the
 * precedence of the instant path above; media / countdown have no foreground.
 */
function stageFrame({
  theme,
  verse,
  media,
  slide,
  countdown,
  reportProgress,
  transition,
  buildStep,
}: {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown?: CountdownState | null
  reportProgress?: boolean
  transition: TransitionSpec
  buildStep?: number
}): { background: ReactNode; foreground: ReactNode | null } {
  if (countdown) {
    return {
      background: (
        <div className="absolute inset-0">
          <CountdownView
            countdown={countdown}
            theme={theme}
            onReachZero={
              reportProgress && countdown.onZero === "black"
                ? () => useBroadcastStore.getState().stopCountdown()
                : undefined
            }
            className="h-full w-full"
          />
        </div>
      ),
      foreground: null,
    }
  }
  if (slide) {
    return {
      background: (
        <div className="absolute inset-0 overflow-hidden">
          <BackgroundMotionLayer motion={slide.background.motion}>
            <ScaledSlideView slide={slide} layer="background" />
          </BackgroundMotionLayer>
        </div>
      ),
      foreground: (
        <div className="absolute inset-0">
          <ScaledSlideView
            slide={slide}
            layer="foreground"
            animateBuilds
            buildDelaySeconds={buildStartDelaySeconds(transition)}
            buildStep={buildStep ?? 0}
          />
        </div>
      ),
    }
  }
  if (media) {
    return {
      background: (
        <div className="absolute inset-0 flex items-center justify-center">
          {media.kind === "image" ? (
            <img
              src={media.src}
              alt={media.name}
              className="h-full w-full"
              style={{ objectFit: objectFitOf(media.fit) }}
            />
          ) : (
            <PreviewVideo media={media} reportProgress={reportProgress} />
          )}
        </div>
      ),
      foreground: null,
    }
  }
  return {
    background: (
      <div className="absolute inset-0 overflow-hidden">
        <BackgroundMotionLayer motion={theme.background.motion}>
          <CanvasVerse theme={theme} verse={verse} layer="background" className="h-full w-full" />
        </BackgroundMotionLayer>
      </div>
    ),
    foreground: (
      <div className="absolute inset-0">
        <CanvasVerse
          theme={theme}
          verse={verse}
          layer="foreground"
          className="h-full w-full"
          revealDelaySeconds={buildStartDelaySeconds(transition)}
        />
      </div>
    ),
  }
}

/** Muted monitor video that mirrors the live fit/pause/restart/seek settings. */
function PreviewVideo({
  media,
  reportProgress,
}: {
  media: MediaItem
  reportProgress?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (media.paused) v.pause()
    else void v.play().catch(() => {})
  }, [media.paused])

  useEffect(() => {
    const v = videoRef.current
    if (!v || media.restartToken === undefined) return
    v.currentTime = trimStart(media)
    if (!media.paused) void v.play().catch(() => {})
  }, [media.restartToken, media.paused, media])

  useEffect(() => {
    const v = videoRef.current
    if (!v || media.seekToken === undefined) return
    v.currentTime = media.seekTime ?? 0
  }, [media.seekToken, media.seekTime])

  // The on-end behavior (shared by the native `ended` event and the trimmed
  // out-point). Only the live Program monitor (`reportProgress`) drives it.
  const runOnEnd = () => {
    switch (media.onEnd) {
      case "next":
        scheduleActions.liveAdvance(1)
        break
      case "black":
        useBroadcastStore.getState().clearProgram()
        break
      default:
        break // "hold" — leave the last frame on screen
    }
  }

  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v) return
    if (reachedOut(v, media)) {
      if (media.loop) v.currentTime = trimStart(media)
      else if (reportProgress) runOnEnd()
      else v.pause()
    }
    if (!reportProgress) return
    useBroadcastStore.getState().setMediaProgress({
      currentTime: v.currentTime,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
    })
  }

  const onEnded = () => {
    if (reportProgress) runOnEnd()
  }

  return (
    <video
      ref={videoRef}
      src={media.src}
      className="h-full w-full"
      style={{ objectFit: objectFitOf(media.fit) }}
      autoPlay
      loop={nativeLoop(media)}
      muted
      playsInline
      onLoadedMetadata={(e) => seekToStart(e.currentTarget, media)}
      onTimeUpdate={onTimeUpdate}
      onEnded={onEnded}
    />
  )
}
