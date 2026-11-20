import { useRef, type ReactNode } from "react"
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
import { loopFromStart, nativeLoop, reachedOut, seekToStart, trimStart } from "@/lib/media-trim"
import { useVideoSync } from "@/hooks/use-video-sync"
import { buildStartDelaySeconds } from "@/lib/transition"
import { mountProgramVideo } from "@/engine/program-video"
import { cn } from "@/lib/utils"

/**
 * A monitor body that is a size container, so the frame inside can fit both
 * its width and its height. Pair it with {@link STAGE_FIT} on the frame.
 */
export const STAGE_BODY =
  "flex min-h-0 flex-1 items-center justify-center p-3 [container-type:size]"
/** The widest 16:9 frame that fits the body. A short body narrows it. */
export const STAGE_FIT = "w-[min(100cqw,100cqh*16/9)]"

interface StagePreviewProps {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown?: CountdownState | null
  /**
   * Set on the Program monitor. A live video shows the engine's program
   * video, which drives the progress bar and the end behavior. The Preview
   * monitor leaves it off and plays its own silent copy.
   */
  program?: boolean
  /**
   * The Program monitor passes this so frames animate like the live output,
   * with the background leading the foreground. The Preview monitor omits it
   * and swaps instantly.
   */
  transition?: TransitionSpec
  backgroundKey?: string
  foregroundKey?: string | null
  /** How many click builds are revealed on the live slide. Program monitor only. */
  buildStep?: number
  className?: string
}

/**
 * A 16:9 view of the Preview or Program stage. It shows media when there is
 * a media layer and the themed verse canvas otherwise, the same choice
 * `live-output-view` makes. The Program monitor also animates between frames
 * with {@link LayeredTransition}.
 */
export function StagePreview({
  theme,
  verse,
  media,
  slide,
  countdown,
  program,
  transition,
  backgroundKey,
  foregroundKey,
  buildStep,
  className,
}: StagePreviewProps) {
  // The Program monitor mirrors the live output's transitions.
  if (transition && backgroundKey) {
    const frame = stageFrame({
      theme,
      verse,
      media,
      slide,
      countdown,
      program,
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

  // The Preview monitor and other static uses swap instantly.
  if (countdown) {
    return (
      <div className={cn("aspect-video w-full overflow-hidden rounded-md bg-black", className)}>
        <CountdownView countdown={countdown} theme={theme} className="h-full w-full" />
      </div>
    )
  }

  if (slide) {
    return (
      <div className={cn("aspect-video w-full overflow-hidden rounded-md bg-black", className)}>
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
        ) : program ? (
          <ProgramVideo />
        ) : (
          <PreviewVideo media={media} />
        )}
      </div>
    )
  }

  return <CanvasVerse theme={theme} verse={verse} className={className} />
}

/**
 * Splits a stage into background and foreground layers for
 * {@link LayeredTransition}. Each fills an absolute container. It picks
 * content in the same order as the instant path above. Media and countdown
 * have no foreground.
 */
function stageFrame({
  theme,
  verse,
  media,
  slide,
  countdown,
  program,
  transition,
  buildStep,
}: {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown?: CountdownState | null
  program?: boolean
  transition: TransitionSpec
  buildStep?: number
}): { background: ReactNode; foreground: ReactNode | null } {
  if (countdown) {
    return {
      background: (
        <div className="absolute inset-0">
          <CountdownView countdown={countdown} theme={theme} className="h-full w-full" />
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
          ) : program ? (
            <ProgramVideo />
          ) : (
            <PreviewVideo media={media} />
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

/** The engine's live video, moved into this box while it is mounted. */
function ProgramVideo() {
  return <div className="h-full w-full" ref={mountProgramVideo} />
}

/** Muted monitor video that follows the fit, pause, restart and seek settings and stops at the out-point. */
function PreviewVideo({ media }: { media: MediaItem }) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useVideoSync(videoRef, media, false)

  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v || !reachedOut(v, media)) return
    if (media.loop) v.currentTime = trimStart(media)
    else v.pause()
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
      onEnded={(e) => loopFromStart(e.currentTarget, media)}
    />
  )
}
