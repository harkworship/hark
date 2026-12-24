import type { Variants } from "motion/react"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type {
  TransitionDirection,
  TransitionEasing,
  TransitionSpec,
  TransitionType,
} from "@/types/transition"

const TRANSITION_TYPES: readonly TransitionType[] = [
  "none",
  "fade",
  "crossfade",
  "slide",
  "zoom",
  "wipe",
  "cover",
  "uncover",
  "flip",
  "dissolve",
  "iris",
]
const EASINGS: readonly TransitionEasing[] = ["linear", "ease-in", "ease-out", "ease-in-out"]
const DIRECTIONS: readonly TransitionDirection[] = ["up", "down", "left", "right"]

const MIN_DURATION_MS = 0
const MAX_DURATION_MS = 5000

/** The foreground layer's enter starts this fraction of the duration after the background's. */
export const FOREGROUND_DELAY_RATIO = 0.45

function clampDuration(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_TRANSITION.durationMs
  return Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, Math.round(ms)))
}

/**
 * Coerce a persisted transition object into a valid {@link TransitionSpec}.
 * Older saves used a `"scale"` type, now `"zoom"`, and a `duration` (ms) field,
 * now `durationMs`. Missing or invalid fields come from
 * {@link DEFAULT_TRANSITION}. Returns the default for `null`, `undefined` or
 * garbage.
 */
export function normalizeLegacyTransition(input: unknown): TransitionSpec {
  if (!input || typeof input !== "object") return { ...DEFAULT_TRANSITION }
  const t = input as Record<string, unknown>

  const rawType = t.type
  let type: TransitionType
  if (rawType === "scale") type = "zoom"
  else if (
    typeof rawType === "string" &&
    (TRANSITION_TYPES as readonly string[]).includes(rawType)
  ) {
    type = rawType as TransitionType
  } else type = DEFAULT_TRANSITION.type

  // Prefer `durationMs`, falling back to the older `duration`.
  const rawDuration = typeof t.durationMs === "number" ? t.durationMs : t.duration
  const durationMs =
    typeof rawDuration === "number" ? clampDuration(rawDuration) : DEFAULT_TRANSITION.durationMs

  const easing =
    typeof t.easing === "string" && (EASINGS as readonly string[]).includes(t.easing)
      ? (t.easing as TransitionEasing)
      : DEFAULT_TRANSITION.easing

  const direction =
    typeof t.direction === "string" && (DIRECTIONS as readonly string[]).includes(t.direction)
      ? (t.direction as TransitionDirection)
      : DEFAULT_TRANSITION.direction

  return { type, durationMs, easing, direction }
}

/**
 * Pick the transition for an incoming frame. The first one set wins, in this
 * order: slide, presentation master, broadcast theme, global default, then
 * {@link DEFAULT_TRANSITION}. Callers pass only the layers that fit the content
 * kind. Verses and songs pass `theme`, presentations pass `slide` and `master`.
 */
export function resolveTransition(layers: {
  slide?: TransitionSpec | null
  master?: TransitionSpec | null
  theme?: TransitionSpec | null
  global?: TransitionSpec | null
}): TransitionSpec {
  return layers.slide ?? layers.master ?? layers.theme ?? layers.global ?? DEFAULT_TRANSITION
}

const EASING_CUBIC: Record<TransitionEasing, [number, number, number, number]> = {
  linear: [0, 0, 1, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
}

/** A cubic-bezier control-point array usable by Motion's `transition.ease` and `animate()`. */
export function easingToCubic(easing: TransitionEasing): [number, number, number, number] {
  return EASING_CUBIC[easing] ?? EASING_CUBIC["ease-in-out"]
}

/** Transition duration in seconds (0 for an instant `"none"` cut). */
export function transitionDurationSeconds(spec: TransitionSpec): number {
  return spec.type === "none" ? 0 : Math.max(0, spec.durationMs) / 1000
}

/** Whether the direction control means anything for this type. */
export function directionMatters(type: TransitionType): boolean {
  return type === "slide" || type === "wipe" || type === "cover" || type === "uncover"
}

/**
 * Seconds after a content change before within-frame builds (element entrances,
 * text reveal) should begin: the background leads, the foreground layer enters,
 * then the builds play.
 */
export function buildStartDelaySeconds(spec: TransitionSpec): number {
  return transitionDurationSeconds(spec) * (FOREGROUND_DELAY_RATIO + 1)
}

function slideOffset(direction: TransitionDirection): {
  enter: { x?: string; y?: string }
  exit: { x?: string; y?: string }
} {
  switch (direction) {
    case "up":
      return { enter: { y: "100%" }, exit: { y: "-100%" } }
    case "down":
      return { enter: { y: "-100%" }, exit: { y: "100%" } }
    case "left":
      return { enter: { x: "100%" }, exit: { x: "-100%" } }
    case "right":
      return { enter: { x: "-100%" }, exit: { x: "100%" } }
  }
}

/** Clip-path pair for a directional wipe: the reveal edge travels toward `direction`. */
export function wipeClips(direction: TransitionDirection): { from: string; to: string } {
  const to = "inset(0% 0% 0% 0%)"
  switch (direction) {
    case "up":
      return { from: "inset(100% 0% 0% 0%)", to }
    case "down":
      return { from: "inset(0% 0% 100% 0%)", to }
    case "left":
      return { from: "inset(0% 0% 0% 100%)", to }
    case "right":
      return { from: "inset(0% 100% 0% 0%)", to }
  }
}

/**
 * The Motion {@link Variants} (`enter`/`center`/`exit`) for a transition type.
 * The compositor applies duration/easing (and the foreground enter delay)
 * separately; variant-level `transition`s here override it where a type needs
 * its own timing.
 *
 * Cover-style types (`wipe`, `cover`, `iris`) put the new frame on top
 * (`zIndex`) while the old one holds still beneath it. Once fully covered the
 * old frame disappears through a delayed instant exit. `uncover` is the
 * reverse. The new frame appears instantly beneath and the old one slides away
 * on top.
 */
export function buildVariants(spec: TransitionSpec, enterDelaySeconds = 0): Variants {
  const durationSec = transitionDurationSeconds(spec)
  // Old frame holds beneath the incoming cover, then is removed instantly.
  const holdExit = {
    opacity: 0,
    zIndex: 0,
    transition: { delay: enterDelaySeconds + durationSec, duration: 0 },
  }

  switch (spec.type) {
    case "none":
      return { enter: { opacity: 1 }, center: { opacity: 1 }, exit: { opacity: 1 } }
    case "fade":
    case "crossfade":
      return { enter: { opacity: 0 }, center: { opacity: 1 }, exit: { opacity: 0 } }
    case "zoom":
      return {
        enter: { opacity: 0, scale: 1.08 },
        center: { opacity: 1, scale: 1 },
        exit: { opacity: 0, scale: 0.96 },
      }
    case "slide": {
      const off = slideOffset(spec.direction)
      return {
        enter: { ...off.enter, opacity: 1 },
        center: { x: 0, y: 0, opacity: 1 },
        exit: { ...off.exit, opacity: 1 },
      }
    }
    case "wipe": {
      const clips = wipeClips(spec.direction)
      return {
        enter: { clipPath: clips.from, opacity: 1, zIndex: 1 },
        center: { clipPath: clips.to, opacity: 1, zIndex: 1 },
        exit: holdExit,
      }
    }
    case "cover": {
      const off = slideOffset(spec.direction)
      return {
        enter: { ...off.enter, opacity: 1, zIndex: 1 },
        center: { x: 0, y: 0, opacity: 1, zIndex: 1 },
        exit: holdExit,
      }
    }
    case "uncover": {
      const off = slideOffset(spec.direction)
      return {
        enter: { x: 0, y: 0, opacity: 1, zIndex: 0 },
        // The incoming frame is revealed in place beneath the outgoing one.
        center: { x: 0, y: 0, opacity: 1, zIndex: 0, transition: { duration: 0 } },
        exit: { ...off.exit, opacity: 1, zIndex: 1 },
      }
    }
    case "flip":
      return {
        enter: { rotateY: -90, opacity: 1, transformPerspective: 1200 },
        center: { rotateY: 0, opacity: 1, transformPerspective: 1200 },
        exit: { rotateY: 90, opacity: 1, transformPerspective: 1200 },
      }
    case "dissolve":
      return {
        enter: { opacity: 0, filter: "blur(12px)" },
        center: { opacity: 1, filter: "blur(0px)" },
        exit: { opacity: 0, filter: "blur(12px)" },
      }
    case "iris":
      return {
        enter: { clipPath: "circle(0% at 50% 50%)", opacity: 1, zIndex: 1 },
        center: { clipPath: "circle(150% at 50% 50%)", opacity: 1, zIndex: 1 },
        exit: holdExit,
      }
  }
}

/**
 * AnimatePresence mode for a spec: `"sync"` overlaps both frames; `"wait"`
 * sequences them (fade-through / instant cut / 3D flip).
 */
export function animatePresenceMode(spec: TransitionSpec): "sync" | "wait" {
  return spec.type === "fade" || spec.type === "none" || spec.type === "flip" ? "wait" : "sync"
}

/**
 * Downgrade a spec for `prefers-reduced-motion`: a short fade (or instant when
 * already `"none"`), never lengthening an already-brief transition.
 */
export function reduceMotionSpec(spec: TransitionSpec): TransitionSpec {
  if (spec.type === "none") return spec
  return { ...spec, type: "fade", durationMs: Math.min(spec.durationMs, 150) }
}

export const TYPE_OPTIONS: { value: TransitionType; label: string }[] = [
  { value: "none", label: "None (cut)" },
  { value: "fade", label: "Fade" },
  { value: "crossfade", label: "Crossfade" },
  { value: "slide", label: "Slide" },
  { value: "zoom", label: "Zoom" },
  { value: "wipe", label: "Wipe" },
  { value: "cover", label: "Cover" },
  { value: "uncover", label: "Uncover" },
  { value: "flip", label: "Flip (3D)" },
  { value: "dissolve", label: "Dissolve" },
  { value: "iris", label: "Iris" },
]

/** A transition said briefly, such as "Fade · 0.5 s". */
export function transitionLabel(t: TransitionSpec): string {
  const name = TYPE_OPTIONS.find((o) => o.value === t.type)?.label ?? t.type
  return t.type === "none" ? name : `${name} · ${(t.durationMs / 1000).toFixed(1)} s`
}
