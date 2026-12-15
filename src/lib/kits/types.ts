/** The original four kits come from scripts/kits-convert.ts. All kits use a 1920×1080 design space. */
import type { KitId } from "../kit-art"

export type { KitId }

export type DesignerKitId = "linocut" | "collage" | "luminist" | "engraving"

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export type FrameRole =
  | "title"
  | "title-2"
  | "notes-bg"
  | "blank-bg"
  | "point"
  | "point-sub"
  | "scripture"
  | "scripture-long"
  | "statement"
  | "lyrics"
  | "announcement"
  | "closing"
  | "lower-third-scripture"
  | "lower-third-lyric"
  | "side-third-scripture"
  | "side-third-lyric"

/** What a text layer holds. `lockup` layers are the series title, drawn by the lockup builder. */
export type SlotName =
  | "lockup"
  | "sub"
  | "reference"
  | "label"
  | "kicker"
  | "title"
  | "heading"
  | "line"
  | "verse"
  | "lyric"
  | "what"
  | "when"
  | "where"

export interface TextStyle {
  family: string
  weight: number
  italic: boolean
  size: number
  colour: string
  /** em, so it scales with the size. */
  letterSpacing: number
  /** A multiple of the size. */
  lineHeight: number
  align: "left" | "center" | "right"
  /** The designer stored the words in capitals, so the Builder capitalises. */
  upper: boolean
}

/** A span of the sample text in another style. `from` and `to` are character offsets. */
export interface StyleRun {
  from: number
  to: number
  colour?: string
  family?: string
  weight?: number
  italic?: boolean
  size?: number
}

/** The part of a style that a key word changes. */
export interface KeyStyle {
  colour?: string
  family?: string
  weight?: number
  italic?: boolean
  size?: number
}

export interface Shadow {
  x: number
  y: number
  blur: number
  colour: string
}

export interface ImageLayer {
  type: "image"
  /** Name of the art file, for example `side`. The ref is `kit:<kit>/<name>`. */
  art: string
  box: Box
  /** The visible part of the picture, as fractions, taken after any flip. */
  crop?: Box
  flipX?: boolean
  flipY?: boolean
  opacity?: number
}

export interface ShapeLayer {
  type: "shape"
  shape: "rect" | "ellipse"
  name: string
  box: Box
  fill: string
  opacity?: number
}

export interface TextLayer {
  type: "text"
  /** Null for words that stay as drawn: the corner bug. */
  slot: SlotName | null
  /** The designer's sample words. */
  text: string
  box: Box
  style: TextStyle
  shadow?: Shadow
  runs?: StyleRun[]
  /** The style a key word takes, taken from the sample's mixed runs. */
  key?: KeyStyle
  /** The box was as wide as one line of the sample, so it is free to widen. */
  tight?: boolean
}

export type Layer = ImageLayer | ShapeLayer | TextLayer

export type Background =
  | { kind: "art"; art: string; flipX?: boolean; fallback: string }
  | { kind: "solid"; colour: string }
  /** Clear, for lower and side thirds that go over a camera feed. */
  | { kind: "none" }

export interface Frame {
  /** The role, plus `.<n>` on a variant that came from the sample service. */
  id: string
  role: FrameRole
  /** The 1-based places in the designer's sample row that use this frame. */
  samples?: number[]
  background: Background
  layers: Layer[]
  /** The calm area of the frame's art, flipped with it. Null when text has no safe area. */
  calm: Box | null
}

export interface FontRole {
  family: string
  weight: number
  italic: boolean
  /** The size range the designs use: smallest, then largest. */
  size: [number, number]
}

export interface KitColour {
  name: string
  hex: string
  use: string
}

export interface ArtInfo {
  ref: string
  calm: Box | null
}

export interface Kit {
  id: KitId
  name: string
  /** A few words the Builder shows the model: the mood. */
  mood: string
  /** A few words on which kind of series it suits. */
  suits: string
  art: Record<string, ArtInfo>
  colours: KitColour[]
  fonts: Record<string, FontRole>
  /** The lockup's drop shadow. Collage only. */
  shadow: Shadow | null
  /** The corner bug as drawn on `notes-bg`, bottom to top. */
  bug: Layer[]
  frames: Frame[]
}

/** One slide of the designer's sample service, kept as words so a test can rebuild it. */
export interface SampleSlide {
  /** 1-based place in the sample row. */
  n: number
  frame: string
  role: FrameRole
  /** The words per slot. A key word is marked as `*word*`. The lockup is the whole title. */
  slots: Partial<Record<SlotName, string>>
}
