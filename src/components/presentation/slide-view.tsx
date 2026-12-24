import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { useReducedMotion } from "motion/react"
import type { Slide, SlideBackground, SlideElement } from "@/types/presentation"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { clickRevealMap } from "@/lib/element-builds"
import { elementBoxStyle, slideBackgroundStyle } from "@/lib/slide-style"
import { fitScreen } from "@/lib/screen-geometry"
import { coveringPicture, hidesBackground } from "@/lib/slide-frame"
import { playable } from "@/lib/playable"
import { cn } from "@/lib/utils"
import { fileUrl } from "@/lib/media-ref"
import { AnimatedElementView, ClickBuildElementView } from "./element-builds"
import { ElementContent } from "./element-content"
import { PlaysAudio, videoProps, type SlideVideos } from "./slide-media"

const ElementView = memo(function ElementView({
  el,
  videos,
  eager,
}: {
  el: SlideElement
  videos: SlideVideos
  eager?: boolean
}) {
  return (
    <div
      // Pick from slide finds an item on a template on trial by this.
      data-view-eid={el.id}
      style={{
        ...elementBoxStyle(el),
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} videos={videos} eager={eager} />
    </div>
  )
})

/** Seconds between successive element builds. */
const BUILD_STAGGER = 0.15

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

/** Which layers of a slide to render. Lets the background animate ahead of the elements. */
export type SlideLayer = "all" | "background" | "foreground"

/**
 * Renders a slide at its native 1920×1080 size. Wrap it in `ScaledSlideView` to
 * fit a container. The editor, monitors, slide strip and live output all use
 * it, so what you author is what airs. It only repaints when the slide object
 * changes, so pass a stable slide such as a memoized `flattenForDisplay`.
 */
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
                  <div key={el.id} style={{ ...elementBoxStyle(el) }}>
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
 * A PowerPoint slide that isn't 16:9, or that is one picture from edge to edge,
 * sits in black bars instead, as it does in PowerPoint's slide show, so nothing
 * past its edge reaches the screen. A picture that covers the whole slide is
 * drawn with the background layer, see `coveringPicture`.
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
  const barred =
    !!slide.origin &&
    (Math.abs(slideW / slideH - SLIDE_W / SLIDE_H) > 0.01 ||
      slide.elements.some((el) => hidesBackground(el, slideW, slideH)))
  const cover = layer === "all" ? undefined : coveringPicture(slide)
  const items = useMemo(
    () =>
      cover ? { ...slide, elements: slide.elements.filter((el) => el.id !== cover.id) } : slide,
    [slide, cover],
  )
  const measured = layer !== "background" || !!cover

  // Start measuring as the slide mounts, so its words aren't held back behind other effects.
  useLayoutEffect(() => {
    if (!measured) return
    const node = ref.current
    if (!node) return
    const fit = (width: number, height: number) => {
      if (width > 0 && height > 0) setScale(Math.min(width / slideW, height / slideH))
    }
    // The observer answers a frame late, which a cut would show as a bare slide.
    if (layer !== "all") fit(node.clientWidth, node.clientHeight)
    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0]!.contentRect
      fit(width, height)
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [layer, measured, slideW, slideH])

  const slideBox: CSSProperties = {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: slideW,
    height: slideH,
    overflow: "hidden",
    transform: `translate(-50%, -50%) scale(${scale})`,
    transformOrigin: "center",
  }
  const coverPicture = cover && scale > 0 && (
    <div style={slideBox}>
      <ElementView el={cover} videos={videos} eager />
    </div>
  )

  if (layer === "background" && barred) {
    return (
      <div
        ref={ref}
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
        {coverPicture}
      </div>
    )
  }

  if (layer === "background") {
    return (
      <div
        ref={ref}
        data-slide-layer="background"
        className={cn("relative h-full w-full overflow-hidden", className)}
        style={slideBackgroundStyle(slide.background)}
      >
        {slide.background.type === "video" && slide.background.video && (
          <SlideBackgroundVideo video={slide.background.video} videos={videos} />
        )}
        {coverPicture}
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
        <div style={slideBox}>
          <SlideView
            slide={items}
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
