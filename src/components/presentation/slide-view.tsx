import {
  createContext,
  lazy,
  memo,
  Suspense,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { motion, useReducedMotion } from "motion/react"
import type { TargetAndTransition } from "motion/react"
import type {
  AudioElement,
  Slide,
  SlideBackground,
  SlideElement,
  ElementAnimation,
} from "@/types/presentation"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { easingToCubic, wipeClips } from "@/lib/transition"
import { clickRevealMap } from "@/lib/element-builds"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { fitScreen } from "@/lib/screen-geometry"
import { frameRadius, imageCropStyle, imageFilter, vignetteBackground } from "@/lib/element-look"
import { loopProps, playable, stillProps } from "@/lib/playable"
import { cn } from "@/lib/utils"
import { fileUrl, mediaUrl } from "@/lib/media-ref"
import { ShapeView } from "./shape-view"
import { TableView } from "./table-view"
import { TextBlock, type ParagraphBuild } from "./text-body"

const ChartView = lazy(() => import("./chart-view").then((m) => ({ default: m.ChartView })))

function boxStyle(el: SlideElement): CSSProperties {
  return {
    position: "absolute",
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
    opacity: el.opacity,
    zIndex: el.zIndex,
  }
}

/**
 * Whether a slide's videos play, with their own sound, or stand still and
 * silent on their first picture. The room, the monitors and the Studio's stage
 * play. A thumbnail stands still. Every place that draws a slide has to say.
 */
export type SlideVideos = "play" | "still"

const videoProps = (videos: SlideVideos, video: { loop?: boolean; mute?: boolean }) =>
  videos === "still"
    ? stillProps
    : { autoPlay: true, ...loopProps(video.loop), muted: video.mute, playsInline: true }

/** True on the main screen, the one surface that plays a slide's sound. */
const PlaysAudio = createContext(false)

/** The sound of a slide: a hidden player on the main screen, plus an optional speaker icon. */
function AudioView({ el }: { el: AudioElement }) {
  const play = useContext(PlaysAudio)
  const src = el.path ? fileUrl(el.path) : (el.src ?? "")
  return (
    <>
      {/* A click-started sound stays silent for now, so it isn't loaded either. */}
      {play && src && el.autoplay && (
        <audio src={playable(src)} autoPlay loop={el.loop ?? false} preload="auto" />
      )}
      {el.visible && (
        <svg
          data-audio-icon
          width="100%"
          height="100%"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#ffffff"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ display: "block", filter: "drop-shadow(0 0 3px rgba(0,0,0,0.6))" }}
        >
          <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="#ffffff" />
          <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        </svg>
      )}
    </>
  )
}

/**
 * The visual of one element, filling its parent box without positioning it.
 * `SlideView` and the editor canvas both use it, so the editor matches what
 * airs pixel for pixel. Memoized so editing one element doesn't repaint the
 * others.
 */
export const ElementContent = memo(function ElementContent({
  el,
  videos,
  build,
}: {
  el: SlideElement
  videos: SlideVideos
  build?: ParagraphBuild
}) {
  if (el.type === "text") return <TextBlock body={el} build={build} />

  if (el.type === "image") {
    const radius = frameRadius(el.frame)
    const vignette = vignetteBackground(el.adjust)
    return (
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: radius,
        }}
      >
        <img
          src={mediaUrl(el.src)}
          alt={el.alt ?? ""}
          draggable={false}
          loading="lazy"
          decoding="async"
          style={{ ...imageCropStyle(el), filter: imageFilter(el) }}
        />
        {vignette && (
          <div
            style={{ position: "absolute", inset: 0, background: vignette, pointerEvents: "none" }}
          />
        )}
      </div>
    )
  }

  if (el.type === "video") {
    // Prefer `path` because asset URLs change between sessions.
    const src = el.path ? fileUrl(el.path) : (el.src ?? "")
    return (
      <video
        src={playable(src)}
        {...videoProps(videos, el)}
        style={{ width: "100%", height: "100%", objectFit: el.fit === "stretch" ? "fill" : el.fit }}
      />
    )
  }

  if (el.type === "shape") return <ShapeView el={el} />
  if (el.type === "table") return <TableView el={el} />
  if (el.type === "chart") {
    return (
      <Suspense fallback={null}>
        <ChartView el={el} />
      </Suspense>
    )
  }
  if (el.type === "audio") return <AudioView el={el} />
  if (el.type === "preview") {
    return (
      <img
        src={mediaUrl(el.src)}
        alt={el.alt ?? ""}
        draggable={false}
        decoding="async"
        style={{ width: "100%", height: "100%", objectFit: "fill", display: "block" }}
      />
    )
  }
  return null
})

const ElementView = memo(function ElementView({
  el,
  videos,
}: {
  el: SlideElement
  videos: SlideVideos
}) {
  return (
    <div
      // Pick from slide finds an item on a template on trial by this.
      data-view-eid={el.id}
      style={{
        ...boxStyle(el),
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} />
    </div>
  )
})

/** Seconds between successive element builds. */
const BUILD_STAGGER = 0.15

/** Offset for a fly-in so the element starts past the slide edge. */
function flyOffset(
  el: SlideElement,
  direction: ElementAnimation["direction"],
  slideW: number,
  slideH: number,
): { x?: number; y?: number } {
  switch (direction ?? "up") {
    case "up":
      return { y: slideH - el.y }
    case "down":
      return { y: -(el.y + el.h) }
    case "left":
      return { x: slideW - el.x }
    case "right":
      return { x: -(el.x + el.w) }
  }
}

function elementTargets(
  el: SlideElement,
  a: ElementAnimation,
  slideW: number,
  slideH: number,
): { initial: TargetAndTransition; animate: TargetAndTransition } {
  // Motion owns `transform`, so the element's rotation and opacity go in the
  // animation targets instead of the style.
  const shown: TargetAndTransition = {
    opacity: el.opacity,
    rotate: el.rotation,
    x: 0,
    y: 0,
    scale: 1,
  }
  switch (a.type) {
    case "fly":
      return {
        initial: { ...shown, ...flyOffset(el, a.direction, slideW, slideH) },
        animate: shown,
      }
    case "zoom":
      return { initial: { ...shown, opacity: 0, scale: 0.5 }, animate: shown }
    case "pop":
      return { initial: { ...shown, opacity: 0, scale: 0.3 }, animate: shown }
    case "wipe": {
      const clips = wipeClips(a.direction ?? "right")
      return {
        initial: { ...shown, clipPath: clips.from },
        animate: { ...shown, clipPath: clips.to },
      }
    }
    default: // fade
      return { initial: { ...shown, opacity: 0 }, animate: shown }
  }
}

/**
 * An element whose entrance build plays when its slide goes on air. The motion
 * wrapper is the positioned element box, so zoom and pop scale around the
 * element and fly starts past the slide edge. Text elements with `byParagraph`
 * build line by line through {@link Para}.
 */
function AnimatedElementView({
  el,
  videos,
  delaySeconds,
  slideW,
  slideH,
}: {
  el: SlideElement
  videos: SlideVideos
  delaySeconds: number
  slideW: number
  slideH: number
}) {
  const a = el.animation!
  if (a.byParagraph && el.type === "text") {
    // The box shows immediately; its paragraphs build in sequence.
    return (
      <div style={{ ...boxStyle(el) }}>
        <ElementContent el={el} videos={videos} build={{ animation: a, delaySeconds }} />
      </div>
    )
  }

  const { initial, animate } = elementTargets(el, a, slideW, slideH)
  return (
    <motion.div
      initial={initial}
      animate={animate}
      transition={
        a.type === "pop"
          ? { type: "spring", bounce: 0.4, duration: a.durationMs / 1000, delay: delaySeconds }
          : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay: delaySeconds }
      }
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.w,
        height: el.h,
        zIndex: el.zIndex,
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} />
    </motion.div>
  )
}

/**
 * A click-driven build. It stays mounted and toggles between hidden and shown
 * as Page Down and Page Up move the build cursor. Stepping back fades it out
 * quickly. With `instant` it snaps both ways but still follows the cursor,
 * because hidden content has to stay hidden.
 */
function ClickBuildElementView({
  el,
  videos,
  revealed,
  instant,
  slideW,
  slideH,
}: {
  el: SlideElement
  videos: SlideVideos
  revealed: boolean
  instant: boolean
  slideW: number
  slideH: number
}) {
  const a = el.animation!
  const { initial, animate } = elementTargets(el, a, slideW, slideH)
  const transition = !revealed
    ? { duration: instant ? 0 : 0.15 }
    : instant
      ? { duration: 0 }
      : a.type === "pop"
        ? {
            type: "spring" as const,
            bounce: 0.4,
            duration: a.durationMs / 1000,
            delay: a.delayMs / 1000,
          }
        : {
            duration: a.durationMs / 1000,
            ease: easingToCubic("ease-out"),
            delay: a.delayMs / 1000,
          }
  return (
    <motion.div
      initial={initial}
      animate={revealed ? animate : initial}
      transition={transition}
      style={{
        position: "absolute",
        left: el.x,
        top: el.y,
        width: el.w,
        height: el.h,
        zIndex: el.zIndex,
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} />
    </motion.div>
  )
}

/** Looping motion background for a slide or master, drawn behind the elements. */
export function SlideBackgroundVideo({
  video,
  videos,
}: {
  video: NonNullable<SlideBackground["video"]>
  videos: SlideVideos
}) {
  const src = video.path ? fileUrl(video.path) : (video.src ?? "")
  if (!src) return null
  return (
    <video
      data-background-video=""
      src={playable(src)}
      {...videoProps(videos, video)}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: video.fit === "stretch" ? "fill" : video.fit,
        zIndex: 0,
        // A background never participates in selection/drag in the editor.
        pointerEvents: "none",
      }}
    />
  )
}

/**
 * Renders a slide at its native 1920×1080 size. Wrap it in `ScaledSlideView` to
 * fit a container. The editor, monitors, slide strip and live output all use
 * it, so what you author is what airs. It only repaints when the slide object
 * changes, so pass a stable slide such as a memoized `flattenForDisplay`.
 */
/** Which layers of a slide to render. Lets the background animate ahead of the elements. */
export type SlideLayer = "all" | "background" | "foreground"

export const SlideView = memo(function SlideView({
  slide,
  videos,
  className,
  layer = "all",
  animateBuilds = false,
  buildDelaySeconds = 0,
  buildStep,
  playAudio = false,
}: {
  slide: Slide
  videos: SlideVideos
  className?: string
  layer?: SlideLayer
  /** Play element entrance builds. Only the live output and Program monitor set this. */
  animateBuilds?: boolean
  /** Seconds after the slide transition before the first auto build starts. */
  buildDelaySeconds?: number
  /**
   * How many click builds are revealed. Leave undefined in the editor,
   * thumbnails and stage to show every build.
   */
  buildStep?: number
  /** Play the slide's sound. Only the main screen sets this. */
  playAudio?: boolean
}) {
  const reduceMotion = useReducedMotion()
  const ordered = useMemo(
    () => slide.elements.filter((e) => !e.hidden).sort((a, b) => a.zIndex - b.zIndex),
    [slide.elements],
  )
  // Only auto builds stagger. The operator paces click builds.
  const buildIndex = useMemo(() => {
    const seq = ordered
      .filter(
        (e) =>
          e.animation && e.animation.type !== "none" && (e.animation.trigger ?? "auto") !== "click",
      )
      .sort((a, b) => (a.animation?.order ?? 0) - (b.animation?.order ?? 0))
    return new Map(seq.map((e, i) => [e.id, i]))
  }, [ordered])
  // Live views pass a numeric cursor.
  const revealMap = useMemo(
    () => (animateBuilds && buildStep !== undefined ? clickRevealMap(ordered, buildStep) : null),
    [animateBuilds, buildStep, ordered],
  )
  const builds = animateBuilds && !reduceMotion
  const drawBackground = layer !== "foreground"
  const drawElements = layer !== "background"
  const slideW = slide.size?.w ?? SLIDE_W
  const slideH = slide.size?.h ?? SLIDE_H
  return (
    <PlaysAudio.Provider value={playAudio}>
      <div
        className={className}
        data-slide-layer={layer}
        style={{
          position: "relative",
          width: slideW,
          height: slideH,
          overflow: "hidden",
          // The foreground layer is transparent so the background layer shows through.
          ...(drawBackground ? slideBackgroundStyle(slide.background) : undefined),
        }}
      >
        {drawBackground && slide.background.type === "video" && slide.background.video && (
          <SlideBackgroundVideo video={slide.background.video} videos={videos} />
        )}
        {drawElements &&
          ordered.map((el) => {
            const a = el.animation
            if (!a || a.type === "none") return <ElementView key={el.id} el={el} videos={videos} />

            // Page Down reveals click builds. Reduced motion still hides them
            // and only makes the transition instant.
            if ((a.trigger ?? "auto") === "click" && revealMap) {
              const info = revealMap.get(el.id)
              if (a.byParagraph && el.type === "text") {
                return (
                  <div key={el.id} style={{ ...boxStyle(el) }}>
                    <ElementContent
                      el={el}
                      videos={videos}
                      build={{
                        animation: a,
                        delaySeconds: a.delayMs / 1000,
                        revealedCount: info?.revealed ?? 0,
                        instant: !!reduceMotion,
                      }}
                    />
                  </div>
                )
              }
              return (
                <ClickBuildElementView
                  key={el.id}
                  el={el}
                  videos={videos}
                  revealed={(info?.revealed ?? 0) > 0}
                  instant={!!reduceMotion}
                  slideW={slideW}
                  slideH={slideH}
                />
              )
            }

            // Auto builds play with the slide. Views that don't animate render plain.
            if (builds) {
              const delay =
                buildDelaySeconds + (buildIndex.get(el.id) ?? 0) * BUILD_STAGGER + a.delayMs / 1000
              return (
                <AnimatedElementView
                  key={el.id}
                  el={el}
                  videos={videos}
                  delaySeconds={delay}
                  slideW={slideW}
                  slideH={slideH}
                />
              )
            }
            return <ElementView key={el.id} el={el} videos={videos} />
          })}
      </div>
    </PlaysAudio.Provider>
  )
})

/**
 * Fits a `SlideView` into its container at the slide's authored size, centred.
 * Backgrounds fill the container so solid, gradient and cover backdrops reach
 * every edge of a square or 4:3 projector while slide elements stay uncropped.
 * A PowerPoint slide that isn't 16:9 sits in black bars instead, as it does in
 * PowerPoint's slide show, so nothing past its edge reaches the screen.
 */
export const ScaledSlideView = memo(function ScaledSlideView({
  slide,
  videos,
  className,
  layer = "all",
  animateBuilds = false,
  buildDelaySeconds = 0,
  buildStep,
  playAudio,
}: {
  slide: Slide
  videos: SlideVideos
  className?: string
  layer?: SlideLayer
  animateBuilds?: boolean
  buildDelaySeconds?: number
  buildStep?: number
  playAudio?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  const slideW = slide.size?.w ?? SLIDE_W
  const slideH = slide.size?.h ?? SLIDE_H
  const barred = !!slide.origin && Math.abs(slideW / slideH - SLIDE_W / SLIDE_H) > 0.01

  // Start measuring as the slide mounts, so its words aren't held back behind other effects.
  useLayoutEffect(() => {
    if (layer === "background") return
    const node = ref.current
    if (!node) return
    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0]!.contentRect
      if (width > 0 && height > 0) {
        setScale(Math.min(width / slideW, height / slideH))
      }
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [layer, slideW, slideH])

  if (layer === "background" && barred) {
    return (
      <div
        data-slide-layer="background"
        className={cn(
          "[container-type:size] relative flex h-full w-full items-center justify-center overflow-hidden bg-black",
          className,
        )}
      >
        <div
          className="relative shrink-0 overflow-hidden"
          style={{
            ...fitScreen({ width: slideW, height: slideH }),
            ...slideBackgroundStyle(slide.background),
          }}
        >
          {slide.background.type === "video" && slide.background.video && (
            <SlideBackgroundVideo video={slide.background.video} videos={videos} />
          )}
        </div>
      </div>
    )
  }

  if (layer === "background") {
    return (
      <div
        data-slide-layer="background"
        className={cn("relative h-full w-full overflow-hidden", className)}
        style={slideBackgroundStyle(slide.background)}
      >
        {slide.background.type === "video" && slide.background.video && (
          <SlideBackgroundVideo video={slide.background.video} videos={videos} />
        )}
      </div>
    )
  }

  return (
    <div
      ref={ref}
      // The foreground layer stays clear. It sits over the background layer, which draws the bars.
      className={cn(
        "relative h-full w-full overflow-hidden",
        barred && layer === "all" && "bg-black",
        className,
      )}
      style={layer === "all" && !barred ? slideBackgroundStyle(slide.background) : undefined}
    >
      {layer === "all" &&
        !barred &&
        slide.background.type === "video" &&
        slide.background.video && (
          <SlideBackgroundVideo video={slide.background.video} videos={videos} />
        )}
      {scale > 0 && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            width: slideW,
            height: slideH,
            transform: `translate(-50%, -50%) scale(${scale})`,
            transformOrigin: "center",
          }}
        >
          <SlideView
            slide={slide}
            videos={videos}
            layer={layer === "all" && barred ? "all" : "foreground"}
            animateBuilds={animateBuilds}
            buildDelaySeconds={buildDelaySeconds}
            buildStep={buildStep}
            playAudio={playAudio}
          />
        </div>
      )}
    </div>
  )
})
