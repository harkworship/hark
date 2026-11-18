import { memo, useMemo, useRef, useState, useEffect, type CSSProperties, type ReactNode } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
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
import { hasRichText, runStyle } from "@/lib/rich-text"
import { easingToCubic, wipeClips } from "@/lib/transition"
import { clickRevealMap } from "@/lib/element-builds"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { cn } from "@/lib/utils"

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
  /** Click-driven reveal: paragraphs below this count are shown (undefined = mount cascade). */
  revealedCount?: number
  /** Snap (reduced motion) instead of animating. */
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

/** A paragraph/line that builds in (motion) when `build` is set, else renders plain. */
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
  // Click-driven by-paragraph build: paragraphs toggle with the build cursor.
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
                ? { type: "spring", bounce: 0.4, duration: a.durationMs / 1000, delay: build.delaySeconds }
                : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay: build.delaySeconds }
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
 * The inner text content: rich paragraphs/runs when present (preserving mixed
 * per-run styling and per-paragraph alignment/bullets, e.g. from a PowerPoint
 * import), otherwise the plain `text` (back-compatible with hand-authored text).
 * Box-level font/size/color/etc. are applied by the parent; runs only override.
 * With `build`, each paragraph/line animates in sequence (text builds).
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
                {marker}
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
 * Just the visual of an element, filling its parent box (no positioning). Shared
 * by `SlideView` (read-only) and the editor canvas (interactive), so the editor
 * is pixel-identical to what airs. Memoized: re-renders only when its element
 * actually changes (so editing one element doesn't repaint the others).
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
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: "100%",
            fontFamily: el.fontFamily,
            fontSize: el.fontSize,
            fontWeight: el.fontWeight,
            color: el.color,
            fontStyle: el.italic ? "italic" : "normal",
            textDecoration: el.underline ? "underline" : "none",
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
          }}
        >
          <TextContent el={el} build={build} />
        </div>
      </div>
    )
  }

  if (el.type === "image") {
    return (
      <img
        src={el.src}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        style={{ width: "100%", height: "100%", objectFit: el.fit === "stretch" ? "fill" : el.fit }}
      />
    )
  }

  if (el.type === "video") {
    // Prefer deriving from `path` (asset URLs aren't stable across sessions).
    const src = el.path ? convertFileSrc(el.path) : (el.src ?? "")
    return (
      <video
        src={src}
        autoPlay
        loop={el.loop}
        muted={el.mute}
        playsInline
        style={{ width: "100%", height: "100%", objectFit: el.fit === "stretch" ? "fill" : el.fit }}
      />
    )
  }

  return <ShapeView el={el} />
})

/** SVG-rendered shape: rect (rounded), ellipse (full or pie/arc), or a true line. */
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

  // ellipse — full, or a pie sector when the angle span is < 360
  const start = el.startAngle ?? 0
  const end = el.endAngle ?? 360
  const span = ((end - start) % 360 + 360) % 360
  const isFull = end - start === 0 || Math.abs(end - start) >= 360 || span === 0
  const cx = w / 2
  const cy = h / 2
  const rx = Math.max(0, (w - sw) / 2)
  const ry = Math.max(0, (h - sw) / 2)

  if (isFull) {
    return (
      <svg {...svgProps}>
        {defs}
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={fillValue} stroke={strokeColor} strokeWidth={sw} />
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

/** SVG gradient def for a shape fill (true circle for radial+circle). */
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
    <div style={{ ...boxStyle(el), overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined }}>
      <ElementContent el={el} />
    </div>
  )
})

/** Gap between successive element builds (build order stagger). */
const BUILD_STAGGER = 0.15

/** Off-slide offset for a fly-in, so the element enters from past the slide edge. */
function flyOffset(
  el: SlideElement,
  direction: ElementAnimation["direction"],
): { x?: number; y?: number } {
  switch (direction ?? "up") {
    case "up":
      return { y: SLIDE_H - el.y }
    case "down":
      return { y: -(el.y + el.h) }
    case "left":
      return { x: SLIDE_W - el.x }
    case "right":
      return { x: -(el.x + el.w) }
  }
}

function elementTargets(
  el: SlideElement,
  a: ElementAnimation,
): { initial: TargetAndTransition; animate: TargetAndTransition } {
  // The settled state carries the element's own opacity/rotation — motion owns
  // `transform`, so rotation must live in the targets, not the style.
  const shown: TargetAndTransition = {
    opacity: el.opacity,
    rotate: el.rotation,
    x: 0,
    y: 0,
    scale: 1,
  }
  switch (a.type) {
    case "fly":
      return { initial: { ...shown, ...flyOffset(el, a.direction) }, animate: shown }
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
 * An element whose entrance "build" plays when its slide comes on air. The
 * motion wrapper IS the positioned element box, so zoom/pop scale around the
 * element (not the slide) and fly travels from past the slide edge. Text
 * elements with `byParagraph` instead build line-by-line via {@link Para}.
 */
function AnimatedElementView({ el, delaySeconds }: { el: SlideElement; delaySeconds: number }) {
  const a = el.animation!
  if (a.byParagraph && el.type === "text") {
    // The box shows immediately; its paragraphs build in sequence.
    return (
      <div style={{ ...boxStyle(el) }}>
        <ElementContent el={el} build={{ animation: a, delaySeconds }} />
      </div>
    )
  }

  const { initial, animate } = elementTargets(el, a)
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
 * A click-driven build: stays mounted and toggles between its hidden and shown
 * targets as Page Down/Up moves the build cursor. Hiding (back-step) is a quick
 * fade-back; `instant` (reduced motion) snaps both ways but still respects the
 * cursor — hiding content is semantic, not just decorative.
 */
function ClickBuildElementView({
  el,
  revealed,
  instant,
}: {
  el: SlideElement
  revealed: boolean
  instant: boolean
}) {
  const a = el.animation!
  const { initial, animate } = elementTargets(el, a)
  const transition = !revealed
    ? { duration: instant ? 0 : 0.15 }
    : instant
      ? { duration: 0 }
      : a.type === "pop"
        ? { type: "spring" as const, bounce: 0.4, duration: a.durationMs / 1000, delay: a.delayMs / 1000 }
        : { duration: a.durationMs / 1000, ease: easingToCubic("ease-out"), delay: a.delayMs / 1000 }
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

/** Looping motion background for a slide/master, rendered behind the elements. */
export function SlideBackgroundVideo({ video }: { video: NonNullable<SlideBackground["video"]> }) {
  const src = video.path ? convertFileSrc(video.path) : (video.src ?? "")
  if (!src) return null
  return (
    <video
      src={src}
      autoPlay
      loop={video.loop}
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
 * Renders a slide at its native 1920×1080 design size. Wrap in `ScaledSlideView`
 * (or apply your own transform) to fit a container. Used identically in the
 * editor, the Preview/Program monitors, the slide strip, and the live output —
 * so what you author is exactly what airs. Memoized so it only repaints when the
 * slide object changes (pass a stable slide, e.g. a memoized `flattenForDisplay`).
 */
/** Which layer(s) of a slide to render — lets the background animate ahead of the elements. */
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
  /** Play element entrance builds (live output / Program monitor only). */
  animateBuilds?: boolean
  /** Seconds before the first auto build starts (after the slide transition). */
  buildDelaySeconds?: number
  /**
   * Click-to-build cursor: how many click builds are revealed. Undefined
   * (editor, thumbnails, stage) shows click builds in full.
   */
  buildStep?: number
}) {
  const reduceMotion = useReducedMotion()
  const ordered = useMemo(
    () => [...slide.elements].sort((a, b) => a.zIndex - b.zIndex),
    [slide.elements],
  )
  // Auto-build sequence (click builds are user-paced, so they don't stagger).
  const buildIndex = useMemo(() => {
    const seq = ordered
      .filter(
        (e) =>
          e.animation &&
          e.animation.type !== "none" &&
          (e.animation.trigger ?? "auto") !== "click",
      )
      .sort((a, b) => (a.animation?.order ?? 0) - (b.animation?.order ?? 0))
    return new Map(seq.map((e, i) => [e.id, i]))
  }, [ordered])
  // Click-build reveal state (live contexts pass a numeric cursor).
  const revealMap = useMemo(
    () => (animateBuilds && buildStep !== undefined ? clickRevealMap(ordered, buildStep) : null),
    [animateBuilds, buildStep, ordered],
  )
  const builds = animateBuilds && !reduceMotion
  const drawBackground = layer !== "foreground"
  const drawElements = layer !== "background"
  return (
    <div
      className={className}
      style={{
        position: "relative",
        width: SLIDE_W,
        height: SLIDE_H,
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

          // Click-driven build (Page Down reveals it). Applies even under reduced
          // motion — visibility is semantic — just with instant transitions.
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
              />
            )
          }

          // Auto build (plays with the slide); in non-animated contexts, plain.
          if (builds) {
            const delay =
              buildDelaySeconds + (buildIndex.get(el.id) ?? 0) * BUILD_STAGGER + a.delayMs / 1000
            return <AnimatedElementView key={el.id} el={el} delaySeconds={delay} />
          }
          return <ElementView key={el.id} el={el} />
        })}
    </div>
  )
})

/**
 * Fits a `SlideView` into its container, preserving 16:9 and centering
 * (letterbox). The scale math is identical everywhere, so monitors, strip
 * thumbnails, and the fullscreen output stay WYSIWYG with the editor.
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

  useEffect(() => {
    const node = ref.current
    if (!node) return
    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect
      if (width > 0 && height > 0) {
        setScale(Math.min(width / SLIDE_W, height / SLIDE_H))
      }
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [])

  return (
    <div ref={ref} className={cn("relative h-full w-full overflow-hidden", className)}>
      {scale > 0 && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            width: SLIDE_W,
            height: SLIDE_H,
            transform: `translate(-50%, -50%) scale(${scale})`,
            transformOrigin: "center",
          }}
        >
          <SlideView
            slide={slide}
            layer={layer}
            animateBuilds={animateBuilds}
            buildDelaySeconds={buildDelaySeconds}
            buildStep={buildStep}
          />
        </div>
      )}
    </div>
  )
})
