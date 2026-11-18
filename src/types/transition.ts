/**
 * A content transition — how the live output animates from one frame (verse,
 * slide, media, countdown, or black) to the next. Shared by Scripture/Song
 * broadcast themes, presentation slides/masters, and the global default.
 *
 * `"none"` is an instant cut. The others animate over `durationMs` with
 * `easing`; `direction` matters for `"slide"`, `"wipe"`, `"cover"`, `"uncover"`.
 * Cover-style types (`wipe`/`cover`/`iris`) reveal the new frame OVER the old
 * one, which holds beneath until covered; `uncover` slides the old frame away
 * to reveal the new one already in place; `flip` is a 3D card flip.
 */
export type TransitionType =
  | "none"
  | "fade"
  | "crossfade"
  | "slide"
  | "zoom"
  | "wipe"
  | "cover"
  | "uncover"
  | "flip"
  | "dissolve"
  | "iris"

export type TransitionEasing = "linear" | "ease-in" | "ease-out" | "ease-in-out"

export type TransitionDirection = "up" | "down" | "left" | "right"

export interface TransitionSpec {
  type: TransitionType
  /** Duration of the animation in milliseconds (ignored for `"none"`). */
  durationMs: number
  easing: TransitionEasing
  /** Only meaningful for `"slide"`: the direction the incoming frame travels. */
  direction: TransitionDirection
}

/** The fallback used when no theme/slide/global transition resolves. */
export const DEFAULT_TRANSITION: TransitionSpec = {
  type: "fade",
  durationMs: 400,
  easing: "ease-in-out",
  direction: "up",
}

/**
 * A consistent quick fade used when going to black / clearing, regardless of
 * the outgoing content's own transition.
 */
export const BLACK_TRANSITION: TransitionSpec = {
  type: "fade",
  durationMs: 250,
  easing: "ease-in-out",
  direction: "up",
}
