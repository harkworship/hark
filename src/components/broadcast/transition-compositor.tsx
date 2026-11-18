import { useCallback, useEffect, useRef, type ReactNode } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import type { TargetAndTransition, Variants } from "motion/react"
import { animate } from "motion"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import {
  animatePresenceMode,
  buildVariants,
  easingToCubic,
  FOREGROUND_DELAY_RATIO,
  reduceMotionSpec,
  transitionDurationSeconds,
} from "@/lib/transition"
import type { TransitionSpec } from "@/types/transition"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import type { BackgroundMotion } from "@/types/presentation"

interface TransitionCompositorProps {
  /** Stable identity of the current content; a change of key drives a transition. */
  contentKey: string
  transition: TransitionSpec
  /** Delay (seconds) before the ENTER animation — used to let the background lead. */
  enterDelaySeconds?: number
  children: ReactNode
}

/**
 * Animates between successive content frames in a single layer. Each distinct
 * `contentKey` is a keyed layer inside `AnimatePresence`; when it changes, the
 * outgoing layer animates out — keeping its already-painted pixels, so a canvas
 * frame must draw once and not repaint (see {@link CanvasFrame}) — while the
 * incoming layer animates in, per the {@link TransitionSpec}. Re-pushing the SAME
 * key (a live theme edit, a media-settings patch) updates children without animating.
 *
 * `enterDelaySeconds` delays only the enter (not the exit), so a foreground layer
 * can start after the background.
 */
export function TransitionCompositor({
  contentKey,
  transition,
  enterDelaySeconds = 0,
  children,
}: TransitionCompositorProps) {
  const reduce = useReducedMotion()
  const spec = reduce ? reduceMotionSpec(transition) : transition
  const duration = transitionDurationSeconds(spec)
  const ease = easingToCubic(spec.easing)
  const delay = reduce ? 0 : Math.max(0, enterDelaySeconds)

  const base = buildVariants(spec, delay)
  const baseCenter = base.center as TargetAndTransition
  const variants: Variants = {
    ...base,
    // Enter timing (duration/ease + this layer's enter delay); a variant-level
    // transition (e.g. uncover's instant placement) wins over it.
    center: {
      ...baseCenter,
      transition: { duration, ease, delay, ...baseCenter.transition },
    },
  }

  return (
    <AnimatePresence mode={animatePresenceMode(spec)} initial={false}>
      <motion.div
        key={contentKey}
        variants={variants}
        initial="enter"
        animate="center"
        exit="exit"
        transition={{ duration, ease }}
        style={{ position: "absolute", inset: 0 }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/**
 * Two stacked transition layers: the background and (optionally) the foreground,
 * with the foreground's ENTER delayed so the background settles first — the
 * EasyWorship foreground/background model. Keying them independently means the
 * background stays put when only the text/content changes (no flash).
 */
export function LayeredTransition({
  transition,
  backgroundKey,
  background,
  foregroundKey,
  foreground,
}: {
  transition: TransitionSpec
  backgroundKey: string
  background: ReactNode
  foregroundKey?: string | null
  foreground?: ReactNode
}) {
  const fgDelay = transitionDurationSeconds(transition) * FOREGROUND_DELAY_RATIO
  return (
    <>
      <TransitionCompositor contentKey={backgroundKey} transition={transition}>
        {background}
      </TransitionCompositor>
      {foreground != null && foregroundKey != null && (
        <TransitionCompositor
          contentKey={foregroundKey}
          transition={transition}
          enterDelaySeconds={fgDelay}
        >
          {foreground}
        </TransitionCompositor>
      )}
    </>
  )
}

/**
 * Continuous, subtle motion applied to a frame's BACKGROUND layer — a Ken Burns
 * zoom-pan over stills, or a slow drift/sway (oversized so edges never show).
 * Runs as an infinite mirrored tween on the layer wrapper: GPU compositing
 * only, the canvas/DOM beneath never repaints. Off under reduced motion.
 */
export function BackgroundMotionLayer({
  motion: spec,
  children,
}: {
  motion?: BackgroundMotion | null
  children: ReactNode
}) {
  const reduce = useReducedMotion()
  if (!spec || spec.type === "none" || reduce) return <>{children}</>
  const duration = Math.max(4, (spec.durationMs ?? 20000) / 1000)
  const intensity = Math.min(20, Math.max(1, spec.intensity ?? 6))

  if (spec.type === "kenburns") {
    return (
      <motion.div
        style={{ position: "absolute", inset: 0 }}
        animate={{
          scale: [1, 1 + intensity / 100],
          x: ["0%", `${-intensity / 3}%`],
          y: ["0%", `${-intensity / 4}%`],
        }}
        transition={{ duration, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
      >
        {children}
      </motion.div>
    )
  }

  // drift — a gentle sway on an oversized layer so edges never show.
  const deg = Math.min(4, 1 + intensity / 4)
  return (
    <motion.div
      style={{ position: "absolute", inset: 0, scale: 1.15 }}
      animate={{ rotate: [-deg, deg] }}
      transition={{ duration, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
    >
      {children}
    </motion.div>
  )
}

/**
 * A self-contained, strictly prop-driven verse canvas: it paints once via
 * {@link renderVerse} on mount and only repaints if its own theme/verse/layer
 * props change or a background image finishes loading. Because it never reads
 * live state, an exiting frame keeps its pixels for the crossfade.
 *
 * `layer` splits the draw so the background can transition ahead of the text:
 * `"background"` (bg + textbox + behind overlays), `"foreground"` (text +
 * reference + front overlays, transparent), or `"all"`.
 */
export function CanvasFrame({
  theme,
  verse,
  layer = "all",
  revealDelaySeconds = 0,
}: {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  layer?: "all" | "background" | "foreground"
  /** Seconds before a text reveal starts (after the frame transition). */
  revealDelaySeconds?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const reduceMotion = useReducedMotion()
  // Line-by-line text reveal (foreground layer only).
  const revealActive =
    layer === "foreground" &&
    !reduceMotion &&
    !!verse &&
    (theme.textReveal?.unit ?? "none") !== "none"
  const progressRef = useRef(1)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    canvas.width = theme.resolution.width
    canvas.height = theme.resolution.height
    const result = renderVerse(ctx, theme, verse, {
      scale: 1,
      imageCache: imageCacheRef.current,
      layer,
      reveal: revealActive ? { progress: progressRef.current } : undefined,
    })
    if (!result && layer !== "foreground") {
      ctx.fillStyle = "#000"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }, [theme, verse, layer, revealActive])

  useEffect(() => {
    if (!revealActive) {
      progressRef.current = 1
      draw()
      // Preload bg/overlay images into this frame's own cache; the callback
      // repaints this canvas when they arrive (no-ops after unmount: ref is null).
      if (layer !== "foreground") ensureThemeImages(theme, imageCacheRef.current, draw)
      return
    }
    // Drive the reveal with a motion tween → progressive canvas redraws.
    progressRef.current = 0
    draw()
    const controls = animate(0, 1, {
      duration: (theme.textReveal?.durationMs ?? 1200) / 1000,
      ease: "linear",
      delay: revealDelaySeconds,
      onUpdate: (p) => {
        progressRef.current = p
        draw()
      },
    })
    return () => controls.stop()
  }, [draw, theme, layer, revealActive, revealDelaySeconds])

  // The foreground layer is always transparent (it overlays the background layer).
  const transparent =
    layer === "foreground" ||
    theme.background.type === "video" ||
    theme.background.type === "transparent"
  const showVideo = layer !== "foreground" && theme.background.type === "video" && !!verse

  return (
    <div style={{ position: "absolute", inset: 0 }}>
      {showVideo && <ThemeVideoBackground theme={theme} className="absolute inset-0" />}
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          display: "block",
          objectFit: "contain",
          background: transparent ? "transparent" : "#000",
        }}
      />
    </div>
  )
}
