import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { AnimatePresence, useReducedMotion } from "motion/react"
import type { TargetAndTransition, Variants } from "motion/react"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { ensureThemeFonts } from "@/lib/theme-fonts"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import { MotionDiv } from "@/components/ui/motion-div"
import { useTextReveal } from "./use-text-reveal"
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
  /** Identity of the current content. A new key starts a transition. */
  contentKey: string
  transition: TransitionSpec
  /** Seconds to delay the enter animation so the background can lead. */
  enterDelaySeconds?: number
  /** Lets an empty frame leave at once, where nothing has to settle before the next. */
  dropEmpty?: boolean
  /** The layer this is, set on each frame with its key so the live output can see what is mounted. */
  layer?: Layer
  children: ReactNode
}

/**
 * Animates between content frames in one layer. Each `contentKey` is a keyed
 * child of `AnimatePresence`. When the key changes, the old layer animates out
 * while the new one animates in, following the {@link TransitionSpec}. The old
 * layer keeps the pixels it already painted, so a canvas frame must draw once
 * and never repaint (see {@link CanvasFrame}). Pushing the same key again, as a
 * live theme edit does, updates the children without animating.
 *
 * `enterDelaySeconds` delays only the enter, so a foreground layer can start
 * after the background.
 */
export function TransitionCompositor({
  contentKey,
  transition,
  enterDelaySeconds = 0,
  dropEmpty = false,
  layer,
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
    // A transition set on the variant itself, such as uncover's instant
    // placement, overrides this enter timing.
    center: {
      ...baseCenter,
      transition: { duration, ease, delay, ...baseCenter.transition },
    },
  }
  // A leaving frame keeps the variants it had, so it's told through `custom`.
  if (children == null) {
    variants.exit = (drop: boolean) =>
      drop ? { opacity: 0, transition: { duration: 0 } } : (base.exit as TargetAndTransition)
  }

  return (
    <AnimatePresence mode={animatePresenceMode(spec)} initial={false} custom={dropEmpty}>
      <MotionDiv
        key={contentKey}
        data-frame-layer={layer}
        data-frame-key={contentKey}
        variants={variants}
        initial="enter"
        animate="center"
        exit="exit"
        transition={{ duration, ease }}
        style={{ position: "absolute", inset: 0 }}
      >
        {children}
      </MotionDiv>
    </AnimatePresence>
  )
}

/** A layer of {@link LayeredTransition}. */
export type Layer = "background" | "foreground"

/** The key of the empty frame the words layer holds while there are no words. */
const NO_WORDS = "no words"

/**
 * Stacks a background layer and an optional foreground layer, following
 * EasyWorship's model. The foreground enters late so the background settles
 * first. Each layer has its own key, so the background doesn't flash when only
 * the text changes.
 *
 * Without words the foreground holds an empty frame, so the next words come in
 * after it as they would after others. Words that go with their background go at
 * once: a new layer takes the place of theirs. Words cleared off a background
 * that stays go out with the transition, and words over one already up come in
 * without waiting, as there is nothing to settle first.
 */
export function LayeredTransition({
  transition,
  backgroundKey,
  background,
  foregroundKey,
  foreground,
  wordsCut = 0,
}: {
  transition: TransitionSpec
  backgroundKey: string
  background: ReactNode
  foregroundKey?: string | null
  foreground?: ReactNode
  /** Bumped to drop the words that were up at once, whatever the transition. */
  wordsCut?: number
}) {
  const fgDelay = transitionDurationSeconds(transition) * FOREGROUND_DELAY_RATIO
  const words = foreground == null ? null : (foregroundKey ?? null)
  const empty = words === null
  const [last, setLast] = useState({ words, backgroundKey, layer: 0, back: false })
  if (last.words !== words || last.backgroundKey !== backgroundKey) {
    const stays = last.backgroundKey === backgroundKey
    setLast({
      words,
      backgroundKey,
      layer: last.layer + (empty && last.words !== null && !stays ? 1 : 0),
      back: stays && last.words === null,
    })
  }
  return (
    <>
      <TransitionCompositor contentKey={backgroundKey} transition={transition} layer="background">
        {background}
      </TransitionCompositor>
      <TransitionCompositor
        key={`${last.layer}.${wordsCut}`}
        contentKey={words ?? NO_WORDS}
        transition={transition}
        enterDelaySeconds={last.back ? 0 : fgDelay}
        dropEmpty={last.back}
        layer={empty ? undefined : "foreground"}
      >
        {empty ? null : foreground}
      </TransitionCompositor>
    </>
  )
}

/**
 * Slow motion on a frame's background layer, either a Ken Burns zoom and pan
 * or a drift. It runs as an endless mirrored tween on the wrapper, so only the
 * GPU compositor works and the canvas underneath never repaints. Reduced
 * motion turns it off.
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
      <MotionDiv
        style={{ position: "absolute", inset: 0 }}
        animate={{
          scale: [1, 1 + intensity / 100],
          x: ["0%", `${-intensity / 3}%`],
          y: ["0%", `${-intensity / 4}%`],
        }}
        transition={{ duration, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
      >
        {children}
      </MotionDiv>
    )
  }

  // Drift. The layer is oversized so its edges never show while it sways.
  const deg = Math.min(4, 1 + intensity / 4)
  return (
    <MotionDiv
      style={{ position: "absolute", inset: 0, scale: 1.15 }}
      animate={{ rotate: [-deg, deg] }}
      transition={{ duration, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
    >
      {children}
    </MotionDiv>
  )
}

/**
 * A verse canvas driven only by props. It paints once with {@link renderVerse}
 * on mount and repaints only when its theme, verse or layer props change, or a
 * background image or web font loads. It never reads live state, so an exiting frame keeps
 * its pixels for the crossfade.
 *
 * `layer` splits the draw so the background can transition ahead of the text.
 * `"background"` draws the background, text box and rear overlays.
 * `"foreground"` draws the text, reference and front overlays on a transparent
 * canvas. `"all"` draws everything.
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
  /** Seconds after the frame transition before the text reveal starts. */
  revealDelaySeconds?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const reduceMotion = useReducedMotion()
  // Only the foreground layer reveals text line by line.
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
    let alive = true
    const repaint = () => {
      if (alive) draw()
    }
    // A web font the theme uses may still be loading. Paint again once it
    // arrives, unless this frame has moved on to other props.
    ensureThemeFonts(theme, repaint)
    // Load this layer's images into its cache: the background and overlays
    // behind, or the logos and shapes in front. Paint again as they arrive.
    ensureThemeImages(
      theme,
      imageCacheRef.current,
      repaint,
      layer === "foreground" ? "foreground" : "all",
    )
    return () => {
      alive = false
    }
  }, [draw, theme, layer])

  useTextReveal(draw, progressRef, {
    active: revealActive,
    seconds: (theme.textReveal?.durationMs ?? 1200) / 1000,
    delaySeconds: revealDelaySeconds,
  })

  // The foreground sits over the background layer, so it is always transparent.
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

/** The empty frame the output shows when nothing is live. */
export function BlackFrame() {
  return <div style={{ position: "absolute", inset: 0, background: "#000" }} />
}
