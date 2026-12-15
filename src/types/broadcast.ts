import type { BackgroundMotion, ImageFilterType, SlideGradient, SlideShadow } from "./presentation"
import type { TransitionSpec } from "./transition"

export interface VerseSegment {
  verseNumber?: number
  text: string
}

/**
 * An overlay element on a verse or song theme, either a decorative shape or an
 * image or logo. Coordinates are in the 1920×1080 design space and scale with
 * the rest of the theme at render time. `layer` sets whether it draws behind or
 * in front of the verse and reference text. `zIndex` orders elements within a
 * layer.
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
  /** Marks the church logo the Theme Studio places and the brand kit fills. */
  role?: "logo"
  /** Mirror the image left to right. */
  flip?: boolean
}

export type ThemeOverlay = ThemeShapeOverlay | ThemeImageOverlay

export interface VerseRenderData {
  reference: string
  segments: VerseSegment[]
  /**
   * Optional bilingual companion block, such as the English stanza beside the
   * Twi one. The renderer draws it as a second, slightly muted column. Absent
   * means single-language rendering.
   *
   * `label` is meant for an "English" or "Twi" caption. The renderer ignores
   * it, but callers can already fill it in.
   */
  secondary?: { segments: VerseSegment[]; label?: string }
  /**
   * Set on a hymn slide. The song look in the theme uses it to style
   * choruses apart from verses and to draw the hymn's title line.
   */
  song?: SongSlideInfo
  /**
   * How big the words draw, as a share of the theme's verse size. It carries
   * the Word size setting, and on each part of a verse too long for one slide
   * the size the parts were cut at, so every part keeps the lines it was cut
   * with. The renderer starts at this size and still shrinks words that don't
   * fit. Absent means the theme's own size.
   */
  textScale?: number
}

/** What a hymn slide is, so the output can style it the way the Song designer shows. */
export interface SongSlideInfo {
  /** The section kind as the hymnal stores it. "refrain" counts as a chorus. */
  kind: string
  /** "Verse 1", "Chorus" and so on. */
  label: string
  title: string
  number: number | null
  /** A words and music line, such as "Words: Eliza E. Hewitt · Public domain". */
  credit?: string
}

/** Where a hymn's words sit on the slide. Placement only: no colours or fonts. */
export type SongLayoutId =
  | "centred"
  | "lower-third"
  | "split-title"
  | "large-centred"
  | "left-aligned"
  | "two-columns"

/** How choruses look when they are styled apart from verses. */
export interface SongChorusStyle {
  text: BroadcastTheme["verseText"]
  effect: ThemeTextEffect | null
  /** Photo darkness on chorus slides, 0 to 100. Null keeps the verse darkness. */
  darkness: number | null
}

/** The song look in a theme. Verses use the theme's own verse text and effect. */
export interface ThemeSongDesign {
  layout: SongLayoutId
  /** The chorus layout. Null follows the verse layout. */
  chorusLayout: SongLayoutId | null
  /** Shrink long verses to fit, never below the floor. */
  autoFit: boolean
  /** The hymn title and number along the bottom. */
  footer: boolean
  /** A small "Verse 1" tag in the corner of verse slides. */
  verseTag: boolean
  /** A small "Chorus" tag in the corner of chorus slides. */
  chorusTag: boolean
  /** Null: choruses look the same as verses. */
  chorus: SongChorusStyle | null
  /** A first slide with the hymn number and title. Off in themes saved before it. */
  titleSlide: boolean
  /** Split a section into slides of at most this many lines. Null keeps it whole. */
  linesPerSlide: number | null
  /**
   * The words sit in the theme's own text area and padding, as hymns did
   * before the Song designer. Set on themes saved before it. Picking a layout
   * clears it.
   */
  ownArea?: boolean
}

export interface RenderOptions {
  opacity?: number
  offsetX?: number
  offsetY?: number
  scale?: number // Scale factor for rendering at display size (e.g., 0.42 for 400px panel)
  imageCache?: Map<string, HTMLImageElement>
  /**
   * Which layers to draw. `"background"` is the fill, image, text box and
   * behind overlays. `"foreground"` is the verse text, reference and front
   * overlays on a transparent canvas. This lets a transition animate the
   * background ahead of the text. The default `"all"` draws everything.
   */
  layer?: "all" | "background" | "foreground"
  /**
   * Progressive text reveal. As `progress` goes from 0 to 1 the verse lines
   * fade in one after another, and the reference arrives in the second half.
   * Omit it to draw everything.
   */
  reveal?: { progress: number }
}

/**
 * One text effect on the verse, and on the reference when `reference` is on.
 * The output draws every kind listed here on its canvas. Sizes are in the
 * 1920 x 1080 design space and scale with the theme.
 */
export type TextEffectKind =
  | "none"
  | "shadow"
  | "lift"
  | "outline"
  | "hollow"
  | "glow"
  | "highlight"
  | "box"
  | "echo"

export interface ThemeTextEffect {
  kind: TextEffectKind
  color: string
  /** 0 to 100. How strong the shadow, glow or plate is. */
  intensity: number
  /** Blur in px. For outline and hollow it is the stroke thickness. */
  softness: number
  /** Offset in px for shadow, lift and echo. */
  distance: number
  /** Also draw it on the reference, a little lighter. */
  reference: boolean
}

/**
 * Photo and video adjustments. Each is 0 to 100, except brightness, contrast
 * and warmth, which run from -100 to 100 around 0.
 */
export interface ThemeBackgroundAdjust {
  blur: number
  darken: number
  vignette: number
  brightness: number
  contrast: number
  warmth: number
}

/** A photo filter preset on an image or video background, at a strength from 0 to 100. */
export interface ThemeBackgroundFilter {
  type: ImageFilterType
  strength: number
}

/**
 * Where a photo or video sits in the frame when it is bigger than the screen,
 * as CSS object-position: 0 is the left or top edge, 0.5 the middle, 1 the
 * right or bottom edge.
 */
export interface ThemeBackgroundFocus {
  x: number
  y: number
}

/**
 * A short line of text the operator adds to a theme, such as a series title.
 * It stays the same on every verse. Position and size are in the 1920 x 1080
 * design space. `x` and `y` are the top left of the text.
 */
export interface ThemeLabel {
  text: string
  fontFamily: string
  fontSize: number
  fontWeight: number
  color: string
  x: number
  y: number
}

/** Eye and lock for one layer. Keys are verse, reference, shade, background or an overlay id. */
export interface ThemeLayerState {
  hidden?: boolean
  locked?: boolean
}

export type TextFontStyle = "normal" | "italic"

export type TextHorizontalAlign = "left" | "center" | "right" | "justify"
export type TextVerticalAlign = "top" | "middle" | "bottom"
export type TextTransform = "none" | "uppercase" | "lowercase" | "capitalize"
export type TextDecoration = "none" | "underline" | "line-through"

/**
 * A pre-service countdown shown on the live output. The output window counts
 * down locally from `endsAtEpochMs`, so there is no IPC every second. `onZero`
 * decides what happens at 0. An optional looping `backgroundVideoPath` plays
 * behind it.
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
     * Looping motion background. `path` is the file in the app media folder.
     * The playable `src` comes from `convertFileSrc` at render time and stays
     * out of the persisted theme. The video file doesn't travel with a shared
     * theme.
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
    /** Photo or video adjustments. Only applies to image and video backgrounds. */
    adjust?: ThemeBackgroundAdjust | null
    /** A filter preset on the photo or video. */
    filter?: ThemeBackgroundFilter | null
    /** Where the photo or video sits when it overflows the screen. Absent means centred. */
    focus?: ThemeBackgroundFocus | null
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
    fontStyle?: TextFontStyle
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
    fontStyle?: TextFontStyle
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
   * Progressive text reveal. The verse text builds in line by line over
   * `durationMs` after the content comes on air, on the foreground layer only.
   * When absent or `"none"` the text appears with the frame.
   */
  textReveal?: {
    unit: "none" | "line"
    durationMs: number
  }
  /** Shapes and images drawn behind or in front of the verse text. */
  overlays?: ThemeOverlay[]
  /**
   * The text effect from the Theme Studio. When absent, the older
   * `verseText.shadow` and `verseText.outline` draw as before.
   */
  textEffect?: ThemeTextEffect | null
  /** Hidden and locked layers. */
  layers?: Record<string, ThemeLayerState>
  /** A line of text such as a series title, drawn in front of the verse. */
  label?: ThemeLabel | null
  /**
   * The song look from the Song designer. Absent on older themes, which then
   * draw hymns with the defaults in `songDesignOf`.
   */
  song?: ThemeSongDesign | null
}
