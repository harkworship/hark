import type { BackgroundMotion, SlideGradient, SlideShadow } from "./presentation"
import type { TransitionSpec } from "./transition"

export interface VerseSegment {
  verseNumber?: number
  text: string
}

/**
 * A layered overlay element on a verse/song theme — a decorative shape or an
 * image/logo. Coordinates are in the 1920×1080 design space (scaled with the
 * rest of the theme at render time). `layer` controls whether it draws behind or
 * in front of the verse/reference text; `zIndex` orders elements within a layer.
 */
export interface ThemeOverlayBase {
  id: string
  x: number
  y: number
  w: number
  h: number
  rotation: number
  opacity: number
  layer: "behind" | "front"
  zIndex: number
}

export interface ThemeShapeOverlay extends ThemeOverlayBase {
  type: "shape"
  shape: "rect" | "ellipse" | "line"
  fill: string
  fillType?: "solid" | "gradient"
  fillGradient?: SlideGradient | null
  stroke: string
  strokeWidth: number
  radius: number
  shadow?: SlideShadow | null
  lineCap?: "butt" | "round" | "square"
}

export interface ThemeImageOverlay extends ThemeOverlayBase {
  type: "image"
  /** Embedded base64 data URL (portable, like background images). */
  src: string
  fit: "cover" | "contain" | "stretch"
}

export type ThemeOverlay = ThemeShapeOverlay | ThemeImageOverlay

export interface VerseRenderData {
  reference: string
  segments: VerseSegment[]
  /**
   * Optional bilingual companion block (e.g. the English stanza under the Twi
   * one). Rendered beneath the primary text at a reduced size, slightly muted.
   * Absent = single-language rendering, unchanged.
   *
   * `label` is reserved for a future "English"/"Twi" caption and is currently
   * unused by the renderer — kept in the type so callers can populate it now.
   */
  secondary?: { segments: VerseSegment[]; label?: string }
}

export interface RenderOptions {
  opacity?: number
  offsetX?: number
  offsetY?: number
  scale?: number               // Scale factor for rendering at display size (e.g., 0.42 for 400px panel)
  imageCache?: Map<string, HTMLImageElement>
  /**
   * Which layer(s) to draw. `"background"` = bg fill/image/textbox + behind
   * overlays; `"foreground"` = verse text + reference + front overlays (on a
   * transparent canvas). Lets a transition animate the background ahead of the
   * text. Default `"all"` draws everything.
   */
  layer?: "all" | "background" | "foreground"
  /**
   * Progressive text reveal: `progress` 0→1 fades the verse lines in
   * sequentially (the reference arrives in the second half). Omitted = full draw.
   */
  reveal?: { progress: number }
}

export type TextHorizontalAlign = "left" | "center" | "right" | "justify"
export type TextVerticalAlign = "top" | "middle" | "bottom"
export type TextTransform = "none" | "uppercase" | "lowercase" | "capitalize"
export type TextDecoration = "none" | "underline" | "line-through"

/**
 * A pre-service countdown shown on the live output. The output window ticks it
 * down locally from `endsAtEpochMs` (no per-second IPC). `onZero` decides what
 * happens at 0; an optional looping `backgroundVideoPath` plays behind it.
 */
export interface CountdownState {
  endsAtEpochMs: number
  message: string
  onZero: "black" | "hold" | "message"
  endMessage?: string
  backgroundVideoPath?: string
}

export interface BroadcastTheme {
  id: string
  name: string
  builtin: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
  resolution: { width: number; height: number }
  background: {
    type: "solid" | "gradient" | "image" | "transparent" | "video"
    color: string
    gradient: {
      type: "linear" | "radial"
      angle: number
      stops: { color: string; position: number }[]
    } | null
    image: {
      url: string
      fit: "cover" | "contain" | "stretch"
      blur: number
      brightness: number
      tint: string | null
    } | null
    /**
     * Looping motion background. `path` is the file in the app media folder; the
     * playable `src` is derived at render time via `convertFileSrc` (kept out of
     * the persisted theme so it stays small — the video file doesn't travel with
     * a shared theme).
     */
    video?: {
      path: string
      fit: "cover" | "contain" | "stretch"
      loop: boolean
      mute: boolean
      inPoint?: number
      outPoint?: number
    } | null
    /** Continuous background motion (Ken Burns / drift) on the live output. */
    motion?: BackgroundMotion | null
  }
  textBox: {
    enabled: boolean
    color: string
    opacity: number
    borderRadius: number
    padding: number
  }
  verseText: {
    fontFamily: string
    fontSize: number
    fontWeight: number
    color: string
    horizontalAlign?: TextHorizontalAlign
    verticalAlign?: TextVerticalAlign
    textTransform?: TextTransform
    textDecoration?: TextDecoration
    lineHeight: number
    letterSpacing: number
    shadow: { color: string; blur: number; x: number; y: number } | null
    outline: { color: string; width: number } | null
  }
  verseNumbers: {
    visible: boolean
    fontSize: number
    color: string
    superscript: boolean
  }
  reference: {
    fontFamily: string
    fontSize: number
    fontWeight: number
    color: string
    horizontalAlign?: TextHorizontalAlign
    verticalAlign?: TextVerticalAlign
    textTransform?: TextTransform
    textDecoration?: TextDecoration
    uppercase: boolean
    letterSpacing: number
    position: "above" | "below" | "inline"
  }
  layout: {
    anchor:
      | "center"
      | "top-left"
      | "top-center"
      | "top-right"
      | "bottom-left"
      | "bottom-center"
      | "bottom-right"
    offsetX: number
    offsetY: number
    padding: { top: number; right: number; bottom: number; left: number }
    textAlign: "left" | "center" | "right"
    backgroundWidth: number
    backgroundHeight: number
    textAreaWidth: number
    textAreaHeight: number
    referenceGap?: number
  }
  transition: TransitionSpec
  /**
   * Progressive text reveal: the verse text builds in line-by-line over
   * `durationMs` after the content comes on air (foreground layer only).
   * Absent / `"none"` = the text appears with the frame.
   */
  textReveal?: {
    unit: "none" | "line"
    durationMs: number
  }
  /** Layered shapes/images drawn behind/in-front of the verse text. */
  overlays?: ThemeOverlay[]
}
