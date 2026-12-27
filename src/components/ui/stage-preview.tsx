import { useMemo, useRef, type ReactNode } from "react"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { CountdownView } from "@/components/broadcast/countdown-view"
import {
  LayeredTransition,
  BackgroundMotionLayer,
  BlackFrame,
} from "@/components/broadcast/transition-compositor"
import type { BroadcastTheme, VerseRenderData, MediaItem, Slide, CountdownState } from "@/types"
import type { TransitionSpec } from "@/types/transition"
import type { SoundLight } from "@/types/sound-background"
import { loadLater } from "@/components/load-later"
import { mediaStyle } from "@/lib/media-frame"
import { loopFromOut, loopFromStart, nativeLoop, reachedOut, seekToStart } from "@/lib/media-trim"
import { pause, playable } from "@/lib/playable"
import { useVideoSync } from "@/hooks/use-video-sync"
import { buildStartDelaySeconds } from "@/lib/transition"
import { adaptThemeToScreen, fitScreen, type ScreenSize } from "@/lib/screen-geometry"
import { mountProgramVideo } from "@/engine/program-video"
import { cn } from "@/lib/utils"

const SoundItemStill = loadLater(() =>
  import("@/components/broadcast/sound-still").then((m) => m.SoundItemStill),
)
const SoundStill = loadLater<{ light: SoundLight }>(() =>
  import("@/components/broadcast/sound-still").then((m) => m.SoundStill),
)

/**
 * The widest 16:9 frame that fits a size container such as `Monitor`. A short
 * monitor narrows it.
 */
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
  /** The light behind the words. The Program monitor shows a still of it. */
  sound?: SoundLight | null
  /** Target projector dimensions. Reflows verses/songs and frames the box to match. */
  screenSize?: ScreenSize
  className?: string
}

/** Operator monitors are silent: only the room window plays audio. */
function muteTheme(theme: BroadcastTheme): BroadcastTheme {
  const video = theme.background.video
  if (!video || video.mute) return theme
  return { ...theme, background: { ...theme.background, video: { ...video, mute: true } } }
}

function muteSlide(slide: Slide | null): Slide | null {
  if (!slide) return null
  const bgUnmuted = !!slide.background.video && !slide.background.video.mute
  const elUnmuted = slide.elements.some((el) => el.type === "video" && !el.mute)
  if (!bgUnmuted && !elUnmuted) return slide
  return {
    ...slide,
    background:
      bgUnmuted && slide.background.video
        ? { ...slide.background, video: { ...slide.background.video, mute: true } }
        : slide.background,
    elements: elUnmuted
      ? slide.elements.map((el) => (el.type === "video" && !el.mute ? { ...el, mute: true } : el))
      : slide.elements,
  }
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
  sound,
  screenSize,
  className,
}: StagePreviewProps) {
  const silentTheme = useMemo(
    () => adaptThemeToScreen(muteTheme(theme), screenSize),
    [theme, screenSize],
  )
  const silentSlide = useMemo(() => muteSlide(slide), [slide])
  const boxStyle = screenSize ? fitScreen(screenSize) : undefined
  // isolate: a wipe or a push lifts its layer, and the monitor's tag and ring
  // must stay in front of it.
  const frameClass = screenSize
    ? "relative isolate shrink-0 overflow-hidden rounded-md bg-black"
    : "relative isolate aspect-video w-full overflow-hidden rounded-md bg-black"

  // The Program monitor mirrors the live output's transitions.
  if (transition && backgroundKey) {
    const frame = stageFrame({
      theme: silentTheme,
      verse,
      media,
      slide: silentSlide,
      countdown,
      program,
      transition,
      buildStep,
    })
    return (
      <div className={cn(frameClass, className)} style={boxStyle}>
        <LayeredTransition
          transition={transition}
          backgroundKey={backgroundKey}
          background={frame.background}
          between={sound && <SoundStill light={sound} />}
          foregroundKey={foregroundKey}
          foreground={frame.foreground}
        />
      </div>
    )
  }

  // The Preview monitor and other static uses swap instantly.
  if (countdown) {
    return (
      <div className={cn(frameClass, className)} style={boxStyle}>
        <CountdownView countdown={countdown} theme={silentTheme} className="h-full w-full" />
      </div>
    )
  }

  if (silentSlide) {
    return (
      <div className={cn(frameClass, className)} style={boxStyle}>
        <ScaledSlideView slide={silentSlide} videos="play" />
      </div>
    )
  }

  if (media?.kind === "sound") {
    return (
      <div className={cn(frameClass, className)} style={boxStyle}>
        <SoundItemStill />
      </div>
    )
  }

  if (media) {
    return (
      <div
        className={cn(frameClass, "flex items-center justify-center", className)}
        style={boxStyle}
      >
        {media.kind === "image" ? (
          <img
            src={media.src}
            alt={media.name}
            className="h-full w-full"
            style={mediaStyle(media)}
          />
        ) : program ? (
          <ProgramVideo />
        ) : (
          <PreviewVideo media={media} />
        )}
      </div>
    )
  }

  return (
    <div className={cn(frameClass, className)} style={boxStyle}>
      <CanvasVerse theme={silentTheme} verse={verse} className="h-full w-full rounded-none" />
    </div>
  )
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
            <ScaledSlideView slide={slide} videos="play" layer="background" />
          </BackgroundMotionLayer>
        </div>
      ),
      foreground: (
        <div className="absolute inset-0">
          <ScaledSlideView
            slide={slide}
            videos="play"
            layer="foreground"
            animateBuilds
            buildDelaySeconds={buildStartDelaySeconds(transition)}
            buildStep={buildStep ?? 0}
          />
        </div>
      ),
    }
  }
  // The light is drawn between the layers.
  if (media?.kind === "sound") return { background: <BlackFrame />, foreground: null }
  if (media) {
    return {
      background: (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
          {media.kind === "image" ? (
            <img
              src={media.src}
              alt={media.name}
              className="h-full w-full"
              style={mediaStyle(media)}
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
  return <div className="h-full w-full overflow-hidden" ref={mountProgramVideo} />
}

/** Muted monitor video that follows the fit, pause, restart and seek settings and stops at the out-point. */
function PreviewVideo({ media }: { media: MediaItem }) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useVideoSync(videoRef, media, false)

  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v || !reachedOut(v, media)) return
    if (media.loop) loopFromOut(v, media)
    else pause(v)
  }

  return (
    <video
      ref={videoRef}
      src={playable(media.src)}
      className="h-full w-full"
      style={mediaStyle(media)}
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
