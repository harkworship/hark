import {
  memo,
  useMemo,
  useRef,
  useState,
  useEffect,
  type CSSProperties,
  type ReactNode,
} from "react"
import { motion, useReducedMotion } from "motion/react"
import type { TargetAndTransition } from "motion/react"
import type {
  Slide,
  SlideBackground,
  SlideElement,
  ShapeElement,
  TextElement,
  SlideGradient,
  ElementAnimation,
} from "@/types/presentation"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { cssFamily, hasRichText, runStyle } from "@/lib/rich-text"
import { easingToCubic, wipeClips } from "@/lib/transition"
import { clickRevealMap } from "@/lib/element-builds"
import { slideBackgroundStyle } from "@/lib/slide-style"
import {
  frameRadius,
  imageCropStyle,
  imageFilter,
  textEffectStyle,
  vignetteBackground,
} from "@/lib/element-look"
import { loopProps, playable } from "@/lib/playable"
import { cn } from "@/lib/utils"
import { fileUrl, mediaUrl } from "@/lib/media-ref"

const NEWLINE = String.fromCharCode(10)
const BULLET = "•  "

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

/** Per-paragraph build threaded from an animated text element (`byParagraph`). */
interface ParagraphBuild {
  animation: ElementAnimation
  /** Seconds before the first paragraph starts. */
  delaySeconds: number
  /** Paragraphs below this count are shown. Undefined plays the mount cascade instead. */
  revealedCount?: number
  /** Snap into place instead of animating, for reduced motion. */
  instant?: boolean
}

const PARAGRAPH_STAGGER = 0.12

function paragraphTargets(a: ElementAnimation): {
  initial: TargetAndTransition
  animate: TargetAndTransition
} {
  switch (a.type) {
    case "fly": {
      const off =
        a.direction === "down"
          ? { y: "-0.9em" }
          : a.direction === "left"
            ? { x: "0.9em" }
            : a.direction === "right"
              ? { x: "-0.9em" }
              : { y: "0.9em" }
      return { initial: { opacity: 0, ...off }, animate: { opacity: 1, x: 0, y: 0 } }
    }
    case "zoom":
    case "pop":
      return { initial: { opacity: 0, scale: 0.85 }, animate: { opacity: 1, scale: 1 } }
    case "wipe": {
      const clips = wipeClips(a.direction ?? "right")
      return { initial: { clipPath: clips.from }, animate: { clipPath: clips.to } }
    }
    default:
      return { initial: { opacity: 0 }, animate: { opacity: 1 } }
  }
}

/** A paragraph or line that animates in when `build` is set and renders plain otherwise. */
function Para({
  index,
  build,
  style,
  children,
}: {
  index: number
  build?: ParagraphBuild
  style?: CSSProperties
  children: ReactNode
}) {
  if (!build) return <div style={style}>{children}</div>
  const a = build.animation
  const t = paragraphTargets(a)
  // In a click-driven build, each paragraph toggles with the build cursor.
  if (build.revealedCount !== undefined) {
    const revealed = index < build.revealedCount
    return (
      <motion.div
        initial={t.initial}
        animate={revealed ? t.animate : t.initial}
        transition={
          !revealed
            ? { duration: build.instant ? 0 : 0.15 }
            : build.instant
              ? { duration: 0 }
              : a.type === "pop"
                ? {
                    type: "spring",
                    bounce: 0.4,
                    duration: a.durationMs / 1000,
                    delay: build.delaySeconds,
                  }
                : {
                    duration: a.durationMs / 1000,
                    ease: easingToCubic("ease-out"),
                    delay: build.delaySeconds,
                  }
        }
        style={style}
      >
        {children}
      </motion.div>
    )
  }
  const delay = build.delaySeconds + index * PARAGRAPH_STAGGER
  return (
    <motion.div
      initial={t.initial}
      animate={t.animate}
      transition={
        a.type === "pop"
          ? { type: "spring", bounce: 0.4, duration: a.durationMs / 1000, delay }
          : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay }
      }
      style={style}
    >
      {children}
    </motion.div>
  )
}

/**
 * Renders rich paragraphs and runs when present, which keeps per-run styling,
 * alignment and bullets from a PowerPoint import. Falls back to plain `text`.
 * The parent applies box-level font, size and color, and runs only override
 * them. With `build`, each paragraph animates in sequence.
 */
function TextContent({ el, build }: { el: TextElement; build?: ParagraphBuild }) {
  if (hasRichText(el)) {
    const paras = el.paragraphs!
    const numberAt = (i: number) =>
      paras.slice(0, i + 1).filter((q) => (q.list ?? el.list) === "number").length
    return (
      <>
        {paras.map((p, pi) => {
          const list = p.list ?? el.list ?? "none"
          const align = p.align ?? el.align
          const empty = p.runs.every((r) => r.text.length === 0)
          const spans = empty
            ? " "
            : p.runs.map((r, ri) => (
                <span key={ri} style={runStyle(r, el)}>
                  {r.text}
                </span>
              ))
          if (list !== "none") {
            const marker = list === "number" ? `${numberAt(pi)}. ` : BULLET
            return (
              <Para
                key={pi}
                index={pi}
                build={build}
                style={{ textAlign: align, paddingLeft: "1.3em", textIndent: "-1.3em" }}
              >
                <span style={{ textDecoration: el.underline ? "underline" : "none" }}>
                  {marker}
                </span>
                {spans}
              </Para>
            )
          }
          return (
            <Para key={pi} index={pi} build={build} style={{ textAlign: align }}>
              {spans}
            </Para>
          )
        })}
      </>
    )
  }

  const list = el.list ?? "none"
  if (list !== "none") {
    return (
      <>
        {el.text.split(NEWLINE).map((line, i) => (
          <Para
            key={i}
            index={i}
            build={build}
            style={{ paddingLeft: "1.3em", textIndent: "-1.3em" }}
          >
            {list === "number" ? `${i + 1}. ` : BULLET}
            {line || " "}
          </Para>
        ))}
      </>
    )
  }
  if (build) {
    return (
      <>
        {el.text.split(NEWLINE).map((line, i) => (
          <Para key={i} index={i} build={build}>
            {line || " "}
          </Para>
        ))}
      </>
    )
  }
  return <>{el.text}</>
}

/**
 * The visual of one element, filling its parent box without positioning it.
 * `SlideView` and the editor canvas both use it, so the editor matches what
 * airs pixel for pixel. Memoized so editing one element doesn't repaint the
 * others.
 */
export const ElementContent = memo(function ElementContent({
  el,
  build,
}: {
  el: SlideElement
  build?: ParagraphBuild
}) {
  if (el.type === "text") {
    const justify =
      el.vAlign === "top" ? "flex-start" : el.vAlign === "bottom" ? "flex-end" : "center"
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: justify,
          // Text that outgrows its box runs past it, as in PowerPoint, so a
          // tall title is never cut off on the screen.
          overflow: "visible",
        }}
      >
        <div
          style={{
            width: "100%",
            fontFamily: cssFamily(el.fontFamily),
            fontSize: el.fontSize,
            fontWeight: el.fontWeight,
            color: el.color,
            fontStyle: el.italic ? "italic" : "normal",
            // Rich text draws underline on each run, so a run can have it off.
            textDecoration: el.underline && !hasRichText(el) ? "underline" : "none",
            textAlign: el.align,
            lineHeight: el.lineHeight,
            letterSpacing: el.letterSpacing,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            textShadow: el.shadow
              ? `${el.shadow.x}px ${el.shadow.y}px ${el.shadow.blur}px ${el.shadow.color}`
              : undefined,
            WebkitTextStroke: el.outline ? `${el.outline.width}px ${el.outline.color}` : undefined,
            // Paint the fill over the stroke so the outline sits behind the glyphs.
            paintOrder: el.outline ? "stroke fill" : undefined,
            // A Studio effect replaces the plain shadow and outline above.
            ...textEffectStyle(el.effect, el.color, el.fontSize),
          }}
        >
          <TextContent el={el} build={build} />
        </div>
      </div>
    )
  }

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
          alt=""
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
        autoPlay
        {...loopProps(el.loop)}
        muted={el.mute}
        playsInline
        style={{ width: "100%", height: "100%", objectFit: el.fit === "stretch" ? "fill" : el.fit }}
      />
    )
  }

  return <ShapeView el={el} />
})

/** SVG shape. A rounded rect, an ellipse or pie sector, or a line. */
function ShapeView({ el }: { el: ShapeElement }) {
  const w = el.w
  const h = el.h
  const sw = el.strokeWidth
  const filter = el.shadow
    ? `drop-shadow(${el.shadow.x}px ${el.shadow.y}px ${el.shadow.blur}px ${el.shadow.color})`
    : undefined
  const strokeColor = sw > 0 ? el.stroke : "none"

  const useGrad = el.fillType === "gradient" && !!el.fillGradient
  const gradId = `pgrad-${el.id}`
  const fillValue = useGrad ? `url(#${gradId})` : el.fill
  const defs = useGrad ? (
    <defs>
      <SvgGradient id={gradId} g={el.fillGradient!} w={w} h={h} />
    </defs>
  ) : null

  const svgProps = {
    width: "100%",
    height: "100%",
    viewBox: `0 0 ${Math.max(1, w)} ${Math.max(1, h)}`,
    preserveAspectRatio: "none" as const,
    style: { overflow: "visible" as const, filter, display: "block" as const },
  }

  if (el.shape === "line") {
    const t = sw > 0 ? sw : 4
    return (
      <svg {...svgProps}>
        <line
          x1={t / 2}
          y1={h / 2}
          x2={w - t / 2}
          y2={h / 2}
          stroke={el.stroke}
          strokeWidth={t}
          strokeLinecap={el.lineCap ?? "round"}
        />
      </svg>
    )
  }

  if (el.shape === "rect") {
    return (
      <svg {...svgProps}>
        {defs}
        <rect
          x={sw / 2}
          y={sw / 2}
          width={Math.max(0, w - sw)}
          height={Math.max(0, h - sw)}
          rx={el.radius}
          ry={el.radius}
          fill={fillValue}
          stroke={strokeColor}
          strokeWidth={sw}
        />
      </svg>
    )
  }

  // Ellipse. Draws a pie sector when the angle span is under 360.
  const start = el.startAngle ?? 0
  const end = el.endAngle ?? 360
  const span = (((end - start) % 360) + 360) % 360
  const isFull = end - start === 0 || Math.abs(end - start) >= 360 || span === 0
  const cx = w / 2
  const cy = h / 2
  const rx = Math.max(0, (w - sw) / 2)
  const ry = Math.max(0, (h - sw) / 2)

  if (isFull) {
    return (
      <svg {...svgProps}>
        {defs}
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill={fillValue}
          stroke={strokeColor}
          strokeWidth={sw}
        />
      </svg>
    )
  }

  const a0 = (start * Math.PI) / 180
  const a1 = (end * Math.PI) / 180
  const x0 = cx + rx * Math.cos(a0)
  const y0 = cy + ry * Math.sin(a0)
  const x1 = cx + rx * Math.cos(a1)
  const y1 = cy + ry * Math.sin(a1)
  const large = span > 180 ? 1 : 0
  const d = `M ${cx} ${cy} L ${x0} ${y0} A ${rx} ${ry} 0 ${large} 1 ${x1} ${y1} Z`
  return (
    <svg {...svgProps}>
      {defs}
      <path d={d} fill={fillValue} stroke={strokeColor} strokeWidth={sw} strokeLinejoin="round" />
    </svg>
  )
}

/** SVG gradient def for a shape fill. Radial gradients with `circle` stay round. */
function SvgGradient({ id, g, w, h }: { id: string; g: SlideGradient; w: number; h: number }) {
  const stops = (g.stops ?? []).map((s, i) => (
    <stop key={i} offset={`${s.position}%`} stopColor={s.color} />
  ))
  if (g.type === "radial") {
    if (g.shape === "circle") {
      const cx = ((g.cx ?? 50) / 100) * w
      const cy = ((g.cy ?? 50) / 100) * h
      const r = Math.max(1, (Math.min(w, h) / 2) * ((g.radius ?? 50) / 50))
      return (
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r}>
          {stops}
        </radialGradient>
      )
    }
    return (
      <radialGradient id={id} cx={`${g.cx ?? 50}%`} cy={`${g.cy ?? 50}%`} r={`${g.radius ?? 50}%`}>
        {stops}
      </radialGradient>
    )
  }
  return (
    <linearGradient id={id} gradientTransform={`rotate(${(g.angle ?? 0) - 90} 0.5 0.5)`}>
      {stops}
    </linearGradient>
  )
}

const ElementView = memo(function ElementView({ el }: { el: SlideElement }) {
  return (
    <div
      // Pick from slide finds an item on a template on trial by this.
      data-view-eid={el.id}
      style={{
        ...boxStyle(el),
        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
      }}
    >
      <ElementContent el={el} />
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
  delaySeconds,
  slideW,
  slideH,
}: {
  el: SlideElement
  delaySeconds: number
  slideW: number
  slideH: number
}) {
  const a = el.animation!
  if (a.byParagraph && el.type === "text") {
    // The box shows immediately; its paragraphs build in sequence.
    return (
      <div style={{ ...boxStyle(el) }}>
        <ElementContent el={el} build={{ animation: a, delaySeconds }} />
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
      <ElementContent el={el} />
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
  revealed,
  instant,
  slideW,
  slideH,
}: {
  el: SlideElement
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
      <ElementContent el={el} />
    </motion.div>
  )
}

/** Looping motion background for a slide or master, drawn behind the elements. */
export function SlideBackgroundVideo({ video }: { video: NonNullable<SlideBackground["video"]> }) {
  const src = video.path ? fileUrl(video.path) : (video.src ?? "")
  if (!src) return null
  return (
    <video
      data-background-video=""
      src={playable(src)}
      autoPlay
      {...loopProps(video.loop)}
      muted={video.mute}
      playsInline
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
  className,
  layer = "all",
  animateBuilds = false,
  buildDelaySeconds = 0,
  buildStep,
}: {
  slide: Slide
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
        <SlideBackgroundVideo video={slide.background.video} />
      )}
      {drawElements &&
        ordered.map((el) => {
          const a = el.animation
          if (!a || a.type === "none") return <ElementView key={el.id} el={el} />

          // Page Down reveals click builds. Reduced motion still hides them
          // and only makes the transition instant.
          if ((a.trigger ?? "auto") === "click" && revealMap) {
            const info = revealMap.get(el.id)
            if (a.byParagraph && el.type === "text") {
              return (
                <div key={el.id} style={{ ...boxStyle(el) }}>
                  <ElementContent
                    el={el}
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
                delaySeconds={delay}
                slideW={slideW}
                slideH={slideH}
              />
            )
          }
          return <ElementView key={el.id} el={el} />
        })}
    </div>
  )
})

/**
 * Fits a `SlideView` into its container at the slide's authored size, centred.
 * Backgrounds fill the container so solid, gradient and cover backdrops reach
 * every edge of a square or 4:3 projector while slide elements stay uncropped.
 */
export const ScaledSlideView = memo(function ScaledSlideView({
  slide,
  className,
  layer = "all",
  animateBuilds = false,
  buildDelaySeconds = 0,
  buildStep,
}: {
  slide: Slide
  className?: string
  layer?: SlideLayer
  animateBuilds?: boolean
  buildDelaySeconds?: number
  buildStep?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  const slideW = slide.size?.w ?? SLIDE_W
  const slideH = slide.size?.h ?? SLIDE_H

  useEffect(() => {
    if (layer === "background") return
    const node = ref.current
    if (!node) return
    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect
      if (width > 0 && height > 0) {
        setScale(Math.min(width / slideW, height / slideH))
      }
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [layer, slideW, slideH])

  if (layer === "background") {
    return (
      <div
        data-slide-layer="background"
        className={cn("relative h-full w-full overflow-hidden", className)}
        style={slideBackgroundStyle(slide.background)}
      >
        {slide.background.type === "video" && slide.background.video && (
          <SlideBackgroundVideo video={slide.background.video} />
        )}
      </div>
    )
  }

  return (
    <div
      ref={ref}
      className={cn("relative h-full w-full overflow-hidden", className)}
      style={layer === "all" ? slideBackgroundStyle(slide.background) : undefined}
    >
      {layer === "all" && slide.background.type === "video" && slide.background.video && (
        <SlideBackgroundVideo video={slide.background.video} />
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
            layer="foreground"
            animateBuilds={animateBuilds}
            buildDelaySeconds={buildDelaySeconds}
            buildStep={buildStep}
          />
        </div>
      )}
    </div>
  )
})
