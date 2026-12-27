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
  /** Text for screen readers and search. */
  alt?: string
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
  strike?: boolean
  /** Percent. Positive is superscript, negative subscript. */
  baseline?: number
  highlight?: string
  link?: { slide: number } | { url: string }
}

export interface ParagraphBullet {
  char?: string
  /** PowerPoint auto-number scheme, like "arabicPeriod" or "alphaLcParen". */
  auto?: string
  /** First number of an auto-numbered list. Default 1. */
  start?: number
  color?: string
  /** Size as a fraction of the text size. Default 1. */
  size?: number
  font?: string
  /** A picture bullet, a `deck-media/` ref. */
  image?: string
}

/** A paragraph of rich text: a sequence of runs plus paragraph-level options. */
export interface TextParagraph {
  runs: TextRun[]
  /** Per-paragraph alignment override (falls back to the element's `align`). */
  align?: "left" | "center" | "right" | "justify"
  /** Per-paragraph list style (falls back to the element's `list`). */
  list?: "none" | "bullet" | "number"
  /** Line height as a multiple of the font size, or an exact height in px. */
  lineHeight?: number | { px: number }
  /**
   * Size the line is measured from, px, when every run is smaller than the
   * element's `fontSize`. Without it a small paragraph keeps the tall line.
   */
  fontSize?: number
  spaceBefore?: number
  spaceAfter?: number
  /** Indent level 0 to 8. */
  level?: number
  /** Left edge of the text, px. */
  indent?: number
  /** Where the bullet sits relative to `indent`, px. Usually negative. */
  hanging?: number
  bullet?: ParagraphBullet
}

export interface TextInset {
  l: number
  t: number
  r: number
  b: number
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
  /** PowerPoint conversions leave these out when they are off. */
  italic?: boolean
  underline?: boolean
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
  /**
   * none keeps the size and may overflow, shrink fits the text to the box,
   * grow fits the box to the text. Default none. Hark draws all three at the
   * saved size for now.
   */
  fit?: "none" | "shrink" | "grow"
  /** Smallest size shrink may reach, px. Default 0, no limit. */
  minFontSize?: number
  /** Padding inside the box, px. Text boxes without one keep Hark's own padding. */
  inset?: TextInset
  columns?: { count: number; gap: number }
  vertical?: "horz" | "vert" | "vert270"
}

/** Text properties a shape or table cell carries, without the element frame. */
export type TextBody = Omit<TextElement, keyof SlideElementBase | "type">

/** Default text inset, PowerPoint's 0.1 in and 0.05 in at 1080p. */
export const DEFAULT_INSET: TextInset = { l: 14.4, t: 7.2, r: 14.4, b: 7.2 }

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

export type LineDash = "solid" | "dash" | "dot" | "dashDot" | "longDash"

export interface Arrowhead {
  type: "triangle" | "stealth" | "diamond" | "oval" | "arrow"
  w: "sm" | "med" | "lg"
  len: "sm" | "med" | "lg"
}

export interface ShapeElement extends SlideElementBase {
  type: "shape"
  shape: "rect" | "ellipse" | "line" | "path"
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
  /** PowerPoint preset name, like "chevron". Kept so the Studio can offer the same handles. */
  preset?: string
  /** Preset adjust values, like { adj: 25000 }. */
  adjust?: Record<string, number>
  /**
   * SVG path data in a w×h box, set when `shape` is "path". It is drawing
   * data, never a file, unlike `path` on a video.
   */
  path?: string
  /** Arrowheads for lines and open paths. `head` is at the path start. */
  head?: Arrowhead
  tail?: Arrowhead
  dash?: LineDash
  /**
   * Picture fill, drawn clipped to the outline. `src` is a `deck-media/` ref.
   * `flipX` and `flipY` mirror the picture to match a mirrored PowerPoint shape.
   */
  imageFill?: {
    src: string
    fit: "cover" | "stretch"
    flipX?: boolean
    flipY?: boolean
    /** Where the picture sits as [x, y, w, h] fractions of the shape, when the outline doesn't fill it. */
    box?: [number, number, number, number]
  } | null
  /** Text inside the shape. */
  text?: TextBody
  /**
   * Where the words go as [x, y, w, h] fractions of the shape, like the middle of a
   * star. Unset means the whole shape.
   */
  textBox?: [number, number, number, number]
}

export interface TableLine {
  color: string
  width: number
  dash?: LineDash
}

export interface TableCell {
  text: TextBody
  fill?: string
  borders?: { t?: TableLine; r?: TableLine; b?: TableLine; l?: TableLine }
  span?: { cols?: number; rows?: number }
}

export interface TableElement extends SlideElementBase {
  type: "table"
  /** Column widths, px. */
  cols: number[]
  /** Minimum row heights, px. */
  rows: number[]
  /** One row per entry in `rows`. Cells covered by a span are null. */
  cells: (TableCell | null)[][]
  /** Banding from the table style, already resolved into each cell. Kept only so the Studio can restyle. */
  style?: { firstRow?: boolean; bandRows?: boolean; firstCol?: boolean }
}

export interface ChartSeries {
  name: string
  values: (number | null)[]
  color: string
  /** The slices or bars with a colour of their own, one entry per value. The rest take the usual colour. */
  pointColors?: (string | null)[]
  /** Scatter x values. */
  x?: (number | null)[]
  labels?: boolean
}

export interface ChartElement extends SlideElementBase {
  type: "chart"
  kind: "bar" | "column" | "line" | "area" | "pie" | "doughnut" | "scatter"
  stacked?: "none" | "stacked" | "percent"
  categories: string[]
  series: ChartSeries[]
  title?: string
  legend?: "none" | "top" | "right" | "bottom" | "left"
  axes?: { valueMin?: number; valueMax?: number; gridlines?: boolean; format?: string }
  font: { family: string; size: number; color: string }
}

/** Sound from a PowerPoint slide. It plays only on the main screen. */
export interface AudioElement extends SlideElementBase {
  type: "audio"
  /** The sound file, a `deck-media/` ref or a file in the media folder, as on a video. */
  path?: string
  /** A direct URL, for sound that has no `path`. */
  src?: string
  autoplay?: boolean
  loop?: boolean
  /** The speaker icon shows on screen only if true. Default false. */
  visible?: boolean
}

/** An object Hark can't rebuild, shown with the preview picture stored in the .pptx. */
export interface PreviewElement extends SlideElementBase {
  type: "preview"
  /** A `deck-media/` ref. */
  src: string
  what: "ole" | "equation" | "ink" | "other"
}

export type SlideElement =
  | TextElement
  | ImageElement
  | ShapeElement
  | VideoElement
  | TableElement
  | ChartElement
  | AudioElement
  | PreviewElement

/** Which PowerPoint slide a converted slide came from. */
export interface SlideOrigin {
  /** The slide's p:sldId id. It survives reordering in PowerPoint. */
  sldId: number
  /** Hash of the slide part, its layout and its media at the last conversion. */
  hash: string
  /** True once the slide has been edited in Hark. */
  edited?: boolean
}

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
  /** Section name from PowerPoint's Slide Sorter. */
  section?: string
  /** Which PowerPoint slide this came from, on converted decks. */
  origin?: SlideOrigin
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
  /**
   * PowerPoint's own id for each slide, in order. A slide keeps its id when it
   * moves. Missing or empty when Hark couldn't read them.
   */
  slideIds?: number[]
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
  /** Id of the deck a new look was made from. Absent for a deck built from a brief. */
  from?: string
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
