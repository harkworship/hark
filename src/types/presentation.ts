/**
 * Hark presentation model: our own portable slide format (`.harkpres`).
 * All coordinates and sizes are in the fixed 1920×1080 design space; the
 * renderer scales the whole slide to fit any monitor (see `slide-view.tsx`).
 */

import type { TransitionSpec } from "./transition"

export interface SlideGradient {
  type: "linear" | "radial"
  angle: number
  stops: { color: string; position: number }[]
  /** Radial center (% of box), default 50/50. */
  cx?: number
  cy?: number
  /** Radial size (% of box), default 50. */
  radius?: number
  /** Radial shape: stretched to the box (ellipse) or a true circle. */
  shape?: "ellipse" | "circle"
}

/**
 * Continuous, subtle background motion: a Ken Burns zoom-pan over a still, or a
 * slow drift/sway. Runs only on the live output / Program monitor background
 * layer (one mirrored cycle per `durationMs`; `intensity` ≈ percent zoom/sway).
 */
export interface BackgroundMotion {
  type: "none" | "kenburns" | "drift"
  durationMs: number
  intensity: number
}

export interface SlideBackground {
  type: "solid" | "gradient" | "image" | "none" | "video"
  color: string
  gradient?: SlideGradient | null
  /** Image src is an embedded base64 data URL (portable) or an asset URL. */
  image?: { src: string; fit: "cover" | "contain" | "stretch" } | null
  /**
   * Looping motion background. `path` is the file in the app media folder; `src`
   * (the playable asset URL) is derived from it at render time. Stored video
   * files don't travel with a shared/exported deck.
   */
  video?: {
    path?: string
    src?: string
    fit: "cover" | "contain" | "stretch"
    loop: boolean
    mute: boolean
  } | null
  /** Continuous background motion (Ken Burns / drift) on the live output. */
  motion?: BackgroundMotion | null
}

export interface SlideShadow {
  color: string
  blur: number
  x: number
  y: number
}

/**
 * PowerPoint-style entrance animation ("build") for a slide element, played
 * when its slide comes on air (after the slide transition). Lower `order`
 * animates first (staggered); `delayMs` adds extra per-element delay;
 * `direction` applies to fly/wipe. Text elements may build `byParagraph` so
 * each line/bullet animates in sequence.
 */
export interface ElementAnimation {
  type: "none" | "fade" | "fly" | "zoom" | "wipe" | "pop"
  durationMs: number
  delayMs: number
  direction?: "up" | "down" | "left" | "right"
  order?: number
  byParagraph?: boolean
  /**
   * When the entrance plays: `"auto"` (default) with the slide, or `"click"` —
   * each Page Down reveals the next click build (a by-paragraph text element
   * consumes one click per paragraph) before the slide advances.
   */
  trigger?: "auto" | "click"
}

interface SlideElementBase {
  id: string
  /** Position/size in 1920×1080 design-space pixels. */
  x: number
  y: number
  w: number
  h: number
  /** Clockwise rotation in degrees. */
  rotation: number
  /** 0–1. */
  opacity: number
  zIndex: number
  /** Entrance build animation (absent / "none" = appears with the slide). */
  animation?: ElementAnimation
}

/**
 * A styled span of text inside a paragraph. Each property, when present,
 * overrides the owning `TextElement`'s box-level default; when absent the box
 * default applies. This is how mixed formatting (a bold/colored word inside a
 * line) is preserved — e.g. from a PowerPoint import.
 */
export interface TextRun {
  text: string
  fontFamily?: string
  fontSize?: number
  fontWeight?: number
  color?: string
  italic?: boolean
  underline?: boolean
  letterSpacing?: number
}

/** A paragraph of rich text: a sequence of runs plus paragraph-level options. */
export interface TextParagraph {
  runs: TextRun[]
  /** Per-paragraph alignment override (falls back to the element's `align`). */
  align?: "left" | "center" | "right" | "justify"
  /** Per-paragraph list style (falls back to the element's `list`). */
  list?: "none" | "bullet" | "number"
}

export interface TextElement extends SlideElementBase {
  type: "text"
  /**
   * Flat text content. Always kept in sync with `paragraphs` when rich content
   * is present (it's the join of every run). Consumers that only need the words
   * (search, schedule labels) read this; the simple editor edits it directly.
   */
  text: string
  /**
   * Rich content. When present and non-empty it is authoritative for rendering;
   * runs inherit any unset style from the box-level defaults below. Absent for
   * plain text elements (the common, hand-authored case).
   */
  paragraphs?: TextParagraph[]
  // Box-level defaults — also the inheritance base for runs/paragraphs above.
  fontFamily: string
  fontSize: number
  fontWeight: number
  color: string
  italic: boolean
  underline: boolean
  align: "left" | "center" | "right" | "justify"
  vAlign: "top" | "middle" | "bottom"
  lineHeight: number
  letterSpacing: number
  /** Bulleted/numbered list rendering (markers are display-only; text stays raw). */
  list?: "none" | "bullet" | "number"
  shadow?: SlideShadow | null
  outline?: { color: string; width: number } | null
}

export interface ImageElement extends SlideElementBase {
  type: "image"
  /** Embedded base64 data URL or media-library asset URL. */
  src: string
  fit: "cover" | "contain" | "stretch"
}

export interface VideoElement extends SlideElementBase {
  type: "video"
  /** Playable asset URL (derived from `path` at render) or a direct src. */
  src?: string
  /** File in the app media folder; `src` is recomputed from it via `convertFileSrc`. */
  path?: string
  fit: "cover" | "contain" | "stretch"
  loop: boolean
  mute: boolean
}

export interface ShapeElement extends SlideElementBase {
  type: "shape"
  shape: "rect" | "ellipse" | "line"
  fill: string
  /** Fill style — solid color (`fill`) or a gradient (`fillGradient`). */
  fillType?: "solid" | "gradient"
  fillGradient?: SlideGradient | null
  stroke: string
  strokeWidth: number
  /** Corner radius for rects (design px). */
  radius: number
  /** Drop shadow. */
  shadow?: SlideShadow | null
  /** Ellipse sector start angle (deg, 0 = right). Full ellipse when span ≥ 360. */
  startAngle?: number
  /** Ellipse sector end angle (deg). */
  endAngle?: number
  /** Line cap style (line only). */
  lineCap?: "butt" | "round" | "square"
}

export type SlideElement = TextElement | ImageElement | ShapeElement | VideoElement

export interface Slide {
  id: string
  background: SlideBackground
  elements: SlideElement[]
  /** Per-slide transition override (falls back to master → theme → global). */
  transition?: TransitionSpec
}

/**
 * Deck-wide "master": a background + overlay elements (logo/banner) + default
 * element styles applied to every slide. Editing the master re-skins the whole
 * deck; a master can be saved as a reusable theme.
 */
export interface SlideMaster {
  background: SlideBackground
  elements: SlideElement[]
  textDefaults: Partial<TextElement>
  shapeDefaults: Partial<ShapeElement>
  /** Deck-wide default transition (a per-slide `transition` overrides it). */
  transition?: TransitionSpec
}

/**
 * Marks a deck that was imported by rendering a real `.pptx` (via installed
 * PowerPoint) rather than parsed into editable objects. Each slide's background
 * is the rendered PNG; the original file is kept so it can be re-opened in
 * PowerPoint and re-rendered. `slidePaths` are on-disk paths (display URLs are
 * recomputed from them on load, like the media library).
 */
export interface PptxSource {
  kind: "pptx"
  /** Path to the kept `source.pptx` (inside the app's pptx folder). */
  path: string
  /** On-disk paths of the rendered slide PNGs, in order. */
  slidePaths: string[]
  renderedAt: number
}

export interface Presentation {
  id: string
  title: string
  size: { w: number; h: number }
  master: SlideMaster
  slides: Slide[]
  /** Present when this deck is a rendered PowerPoint import (see `PptxSource`). */
  source?: PptxSource
  createdAt: number
  updatedAt: number
}

/** A reusable presentation theme — essentially a saved master. */
export interface PresentationTheme {
  id: string
  name: string
  builtin: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
  master: SlideMaster
}

/** Default design resolution for new presentations. */
export const SLIDE_W = 1920
export const SLIDE_H = 1080
