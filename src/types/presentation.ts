/**
 * Hark's portable slide format (`.harkpres`). All coordinates and sizes are in
 * the fixed 1920×1080 design space. The renderer scales the whole slide to fit
 * any monitor (see `slide-view.tsx`).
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
 * Slow background motion, either a Ken Burns zoom-pan over a still or a drift
 * or sway. Runs only on the background layer of the live output and Program
 * monitor. One mirrored cycle takes `durationMs`. `intensity` is roughly the
 * percent of zoom or sway.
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
  /** Image src is a `deck-media/` ref (see `src/lib/media-ref.ts`), a media-library asset URL, or a data URL in a deck saved by an older Hark. */
  image?: { src: string; fit: "cover" | "contain" | "stretch" } | null
  /**
   * Looping motion background. `path` is the file in the app media folder, and
   * the playable asset URL in `src` comes from it at render time. Video files
   * don't travel with a shared or exported deck.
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
 * PowerPoint-style entrance animation ("build") for a slide element. It plays
 * when the slide comes on air, after the slide transition. Lower `order`
 * animates first, staggered. `delayMs` adds per-element delay. `direction`
 * applies to fly and wipe. Text elements can build `byParagraph` so each line
 * or bullet animates in turn.
 */
export interface ElementAnimation {
  type: "none" | "fade" | "fly" | "zoom" | "wipe" | "pop"
  durationMs: number
  delayMs: number
  direction?: "up" | "down" | "left" | "right"
  order?: number
  byParagraph?: boolean
  /**
   * When the entrance plays. `"auto"`, the default, plays with the slide. With
   * `"click"`, each Page Down reveals the next click build before the slide
   * advances. A by-paragraph text element takes one click per paragraph.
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
  /** Locked elements can't be moved, resized or rotated on the canvas. */
  locked?: boolean
  /** Hidden elements stay in the layer list but don't render anywhere. */
  hidden?: boolean
  /** Elements that share a group id select and move together. */
  groupId?: string
  /** Optional name shown in the layer list. */
  name?: string
  /** What the element is for. The Hark Builder sets it so a restyle can find the title and body. */
  role?: ElementRole
}

/** What a slide element is for. */
export type ElementRole =
  | "title"
  | "subtitle"
  | "body"
  | "caption"
  | "footer"
  | "date"
  | "slideNumber"
  | "decor"
  | "summaryPoint"
  | "summaryTitle"
  | "summaryNumber"

/**
 * A styled span of text inside a paragraph. Each property that is set
 * overrides the owning `TextElement`'s box-level default. Unset ones use the
 * box default. This keeps mixed formatting, like one bold or colored word in a
 * line from a PowerPoint import.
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
   * Flat text content. When rich content exists this is the join of every run
   * and stays in sync with `paragraphs`. Code that only needs the words, like
   * search and schedule labels, reads this. The simple editor edits it directly.
   */
  text: string
  /**
   * Rich content. When present and non-empty the renderer uses it instead of
   * `text`. Runs inherit any unset style from the box-level defaults below.
   * Plain, hand-typed text elements don't have it.
   */
  paragraphs?: TextParagraph[]
  // Box-level defaults. Runs and paragraphs above inherit from these.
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
  /** A preset look from the Effects panel. When set it replaces `shadow` and `outline`. */
  effect?: TextEffect | null
}

export type TextEffectType =
  | "none"
  | "shadow"
  | "lift"
  | "glow"
  | "outline"
  | "hollow"
  | "echo"
  | "neon"

export interface TextEffect {
  type: TextEffectType
  /** 0 to 100. */
  intensity: number
  /** Effect colour. Falls back to a sensible default per effect. */
  color?: string
}

/** The visible part of an image, as fractions of the original picture (0 to 1). */
export interface ImageCrop {
  x: number
  y: number
  w: number
  h: number
}

export type ImageFilterType =
  | "none"
  | "warm"
  | "cool"
  | "mono"
  | "fade"
  | "vivid"
  | "dusk"
  | "film"
  | "bright"

/** Quick adjustments. Brightness and contrast run from -100 to 100, blur and vignette 0 to 100. */
export interface ImageAdjust {
  brightness: number
  contrast: number
  blur: number
  vignette: number
}

export interface ImageElement extends SlideElementBase {
  type: "image"
  /** A `deck-media/` ref, a media-library asset URL, or a data URL in a deck saved by an older Hark. */
  src: string
  fit: "cover" | "contain" | "stretch"
  /** Size of the original picture in pixels. Crop math needs it. */
  natural?: { w: number; h: number }
  crop?: ImageCrop | null
  filter?: { type: ImageFilterType; strength: number } | null
  adjust?: ImageAdjust | null
  frame?: "none" | "circle" | "rounded" | "arch"
  flipX?: boolean
  flipY?: boolean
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
  /** Fill style, either a solid color (`fill`) or a gradient (`fillGradient`). */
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
  /** Canvas size when rendered outside its deck (defaults to 1920×1080). */
  size?: { w: number; h: number }
  /** Per-slide transition override. Falls back to the master, then theme, then global. */
  transition?: TransitionSpec
  /** Hidden slides stay in the deck but are skipped in the service and on air. */
  hidden?: boolean
  /** Speaker notes as plain paragraphs. */
  notes?: string[]
}

/**
 * Deck-wide "master" with a background, overlay elements like a logo or
 * banner, and default element styles for every slide. Editing the master
 * restyles the whole deck. A master can be saved as a reusable theme.
 */
export interface SlideMaster {
  background: SlideBackground
  elements: SlideElement[]
  textDefaults: Partial<TextElement>
  shapeDefaults: Partial<ShapeElement>
  /** Deck-wide default transition (a per-slide `transition` overrides it). */
  transition?: TransitionSpec
  /** Set on the master of a sermon summary theme. Its role boxes are master elements with a summary role. */
  summary?: SummaryRoles
}

/** Where the sermon title goes, and how the point number shows, on a sermon summary slide. */
export interface SummaryRoles {
  title: "top" | "bottom" | "off"
  number: "with-title" | "big" | "off"
  /** Draw the title and number line in capitals. */
  caps?: boolean
}

/**
 * Marks a deck imported by rendering a real `.pptx` in the installed
 * PowerPoint instead of parsing it into editable objects. Each slide's
 * background is the rendered PNG. The original file is kept so it can be
 * reopened in PowerPoint and rendered again. `slidePaths` are on-disk paths,
 * and display URLs are rebuilt from them on load like the media library.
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
  /** Format version. Decks saved before the Studio have none. */
  version?: number
  /** Where the deck came from, when Hark made it. */
  origin?: DeckOrigin
}

/** Where a deck came from. Only the Hark Builder records one for now. */
export type DeckOrigin = BuilderOrigin

/** A deck the Hark Builder made from a typed brief or sermon notes. */
export interface BuilderOrigin {
  kind: "claude"
  /** The model that made the plan. */
  model: string
  at: number
}

/** The current saved deck format. */
export const PRESENTATION_VERSION = 2

/** A reusable presentation theme, which is a saved master. */
export interface PresentationTheme {
  id: string
  name: string
  /** What the theme is for. Themes saved before sermon summaries have none and are for presentations. */
  kind?: "presentation" | "summary"
  builtin: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
  master: SlideMaster
}

/** Default design resolution for new presentations. */
export const SLIDE_W = 1920
export const SLIDE_H = 1080
