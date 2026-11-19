/**
 * The song look, kept free of the canvas so it can be tested on its own:
 * which slides count as choruses, the theme a slide draws with, where each
 * layout puts the words, and how long verses shrink to fit. The output and
 * the Song designer both draw through these, so they cannot disagree.
 */
import type {
  BroadcastTheme,
  SongLayoutId,
  SongSlideInfo,
  ThemeSongDesign,
  TextTransform,
  VerseRenderData,
} from "@/types/broadcast"

/** Long verses shrink to fit, but never below this size on the 1920 x 1080 design. */
export const SONG_MIN_PT = 24

export interface SongLayoutInfo {
  id: SongLayoutId
  name: string
}

export const SONG_LAYOUTS: SongLayoutInfo[] = [
  { id: "centred", name: "Centred" },
  { id: "lower-third", name: "Lower third" },
  { id: "split-title", name: "Split with title" },
  { id: "large-centred", name: "Large centred" },
  { id: "left-aligned", name: "Left aligned" },
  { id: "two-columns", name: "Two columns" },
]

const LAYOUT_IDS = new Set<string>(SONG_LAYOUTS.map((l) => l.id))

export function layoutName(id: SongLayoutId): string {
  return SONG_LAYOUTS.find((l) => l.id === id)?.name ?? "Centred"
}

/** A chorus or a refrain. Both repeat between verses and share a style. */
export function isChorusKind(kind: string | undefined | null): boolean {
  return kind === "chorus" || kind === "refrain"
}

export function isChorusSlide(verse: VerseRenderData | null | undefined): boolean {
  return isChorusKind(verse?.song?.kind)
}

/**
 * The song look a theme draws hymns with. Themes saved before the Song
 * designer have none. They get centred words, or a lower third when the
 * theme already sat at the bottom.
 */
export function songDesignOf(theme: BroadcastTheme): ThemeSongDesign {
  if (theme.song) return theme.song
  return defaultSongDesign(theme)
}

/**
 * The song look a theme starts with. Choruses start on their own layout, the
 * same one as verses, so a layout picked in the designer changes verses only
 * until Include choruses is turned on.
 */
export function defaultSongDesign(theme: BroadcastTheme): ThemeSongDesign {
  const layout = theme.layout.anchor.startsWith("bottom") ? "lower-third" : "centred"
  return {
    layout,
    chorusLayout: layout,
    autoFit: true,
    footer: true,
    verseTag: false,
    chorusTag: false,
    chorus: null,
    titleSlide: false,
    linesPerSlide: null,
  }
}

/** The layout a slide uses: the chorus layout on a chorus, when it has one. */
export function layoutFor(design: ThemeSongDesign, verse: VerseRenderData | null): SongLayoutId {
  if (isChorusSlide(verse) && design.chorusLayout) return design.chorusLayout
  return design.layout
}

/**
 * The theme a hymn slide draws with. A chorus styled apart takes the chorus
 * text, effect and photo darkness. Anything else comes back as it is.
 * Running it twice gives the same theme.
 */
export function songSlideTheme(
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
): BroadcastTheme {
  const chorus = songDesignOf(theme).chorus
  if (!chorus || !isChorusSlide(verse)) return theme
  const adjust = theme.background.adjust
  return {
    ...theme,
    verseText: chorus.text,
    textEffect: chorus.effect,
    background:
      chorus.darkness === null
        ? theme.background
        : {
            ...theme.background,
            adjust: {
              blur: 0,
              vignette: 0,
              brightness: 0,
              contrast: 0,
              warmth: 0,
              ...adjust,
              darken: chorus.darkness,
            },
          },
  }
}

/** Theme fields that never change how a slide draws. */
const NOT_DRAWN = new Set(["id", "name", "builtin", "pinned", "createdAt", "updatedAt"])

/**
 * What a hymn slide's picture depends on, as a list to compare item by item.
 * A chorus styled apart ignores the verse text and effect. A verse or the
 * title slide ignores the chorus style and layout. So a slider on one leaves
 * the other's thumbs alone.
 */
export function slideDeps(theme: BroadcastTheme, verse: VerseRenderData | null): unknown[] {
  const chorus = isChorusSlide(verse)
  const design = theme.song
  const ownStyle = chorus && !!design?.chorus
  const out: unknown[] = []
  const t = theme as unknown as Record<string, unknown>
  for (const k of Object.keys(t).sort()) {
    if (NOT_DRAWN.has(k) || k === "song") continue
    if (ownStyle && (k === "verseText" || k === "textEffect")) continue
    out.push(k, t[k])
  }
  if (design) {
    const d = design as unknown as Record<string, unknown>
    for (const k of Object.keys(d).sort()) {
      if (!chorus && (k === "chorus" || k === "chorusLayout")) continue
      out.push(k, d[k])
    }
  }
  return out
}

// Letter case

export type SongLetterCase = "none" | "uppercase" | "capitalize"

export const LETTER_CASES: { id: SongLetterCase; label: string }[] = [
  { id: "none", label: "As written" },
  { id: "uppercase", label: "CAPITALS" },
  { id: "capitalize", label: "Title Case" },
]

export function letterCaseOf(t: TextTransform | undefined): SongLetterCase {
  return t === "uppercase" || t === "capitalize" ? t : "none"
}

/**
 * Title Case for lyrics: a capital at the start of each word. A letter after
 * an apostrophe stays as it is, so "heav'n" becomes "Heav'n", not "Heav'N".
 */
export function titleCase(text: string): string {
  return text.replace(/(^|[\s"“‘(\-–])(\p{Ll})/gu, (_, lead: string, ch: string) => {
    return lead + ch.toUpperCase()
  })
}

// Placement

export interface SongRect {
  x: number
  y: number
  width: number
  height: number
}

/** Where a layout puts things, on the theme's own design size. */
export interface SongBoxes {
  /** The words sit inside this box. */
  lyrics: SongRect
  align: "left" | "center" | "right"
  /** How much bigger than the verse size the words start, before fitting. */
  sizeFactor: number
  /** Two columns of lines instead of one. */
  columns: 1 | 2
  /** A dark band behind the words (Lower third). */
  band: SongRect | null
  /** The dark title column (Split with title). */
  column: SongRect | null
  /** A thin bar left of the words (Left aligned). */
  bar: boolean
  /** The footer line: its baseline area along the bottom. */
  footer: SongRect
}

/** The screen edge guide the studio draws: 5% in from each side. */
const EDGE = 0.05

export function songBoxes(
  layout: SongLayoutId,
  width: number,
  height: number,
  footer: boolean,
): SongBoxes {
  const ex = width * EDGE
  const ey = height * EDGE
  const footerH = height * 0.05
  const footerBox: SongRect = {
    x: ex,
    y: height - ey - footerH,
    width: width - ex * 2,
    height: footerH,
  }
  // The words stop above the footer, with a gap.
  const bottom = footer ? footerBox.y - height * 0.04 : height - ey
  const top = ey * 2
  const base = {
    align: "center" as const,
    sizeFactor: 1,
    columns: 1 as const,
    band: null,
    column: null,
    bar: false,
    footer: footerBox,
  }
  switch (layout) {
    case "lower-third": {
      const bandY = Math.round(height * 0.6)
      return {
        ...base,
        band: { x: 0, y: bandY, width, height: height - bandY },
        lyrics: {
          x: width * 0.1,
          y: bandY + height * 0.04,
          width: width * 0.8,
          height: bottom - bandY - height * 0.04,
        },
      }
    }
    case "split-title": {
      const colW = Math.round(width / 3)
      return {
        ...base,
        align: "left",
        column: { x: 0, y: 0, width: colW, height },
        lyrics: {
          x: colW + width * 0.05,
          y: top,
          width: width - colW - width * 0.05 - ex,
          height: bottom - top,
        },
      }
    }
    case "large-centred":
      return {
        ...base,
        sizeFactor: 1.25,
        lyrics: { x: ex, y: ey * 1.5, width: width - ex * 2, height: bottom - ey * 1.5 },
      }
    case "left-aligned":
      return {
        ...base,
        align: "left",
        bar: true,
        lyrics: { x: width * 0.12, y: top, width: width * 0.7, height: bottom - top },
      }
    case "two-columns":
      return {
        ...base,
        columns: 2,
        lyrics: { x: width * 0.075, y: top, width: width * 0.85, height: bottom - top },
      }
    case "centred":
    default:
      return {
        ...base,
        lyrics: { x: width * 0.1, y: top, width: width * 0.8, height: bottom - top },
      }
  }
}

/**
 * Where a theme saved before the Song designer put the words: its own text
 * area, placed by its anchor, inside its padding. The offsets are added when
 * the slide draws, as for every layout.
 */
export function ownAreaBox(theme: BroadcastTheme): SongRect {
  const { width: W, height: H } = theme.resolution
  const L = theme.layout
  const w = (L.textAreaWidth / 100) * (L.backgroundWidth / 100) * W
  const h = (L.textAreaHeight / 100) * (L.backgroundHeight / 100) * H
  const a = L.anchor
  const x = a.endsWith("left") ? 0 : a.endsWith("right") ? W - w : (W - w) / 2
  const y = a.startsWith("top") ? 0 : a.startsWith("bottom") ? H - h : (H - h) / 2
  const p = L.padding
  return {
    x: x + p.left,
    y: y + p.top,
    width: Math.max(1, w - p.left - p.right),
    height: Math.max(1, h - p.top - p.bottom),
  }
}

/**
 * Where a slide's words sit with this theme: the layout's boxes, or the
 * theme's own text area while it keeps one. The footer stays where every
 * layout puts it.
 */
export function songBoxesFor(theme: BroadcastTheme, verse: VerseRenderData | null): SongBoxes {
  const design = songDesignOf(theme)
  const { width, height } = theme.resolution
  if (!design.ownArea) return songBoxes(layoutFor(design, verse), width, height, design.footer)
  return {
    ...songBoxes("centred", width, height, design.footer),
    lyrics: ownAreaBox(theme),
    align: theme.layout.textAlign,
  }
}

/**
 * Split a stanza's lines into two columns: the first half on the left. An odd
 * line goes to the left.
 */
export function splitColumns(text: string): [string, string] {
  const lines = text.split("\n")
  if (lines.length < 2) return [text, ""]
  const half = Math.ceil(lines.length / 2)
  return [lines.slice(0, half).join("\n"), lines.slice(half).join("\n")]
}

// Fitting

export interface SongFit {
  /** The size the layout asks for, in design points. */
  layout: number
  /** The size the words draw at. */
  size: number
  /** True when even the floor does not fit, or fitting is off and it runs over. */
  overflow: boolean
}

/**
 * The biggest whole size from `layout` down to `floor` that fits. `fits`
 * says whether the words fit at a size. When nothing fits, the words draw at
 * the floor and `overflow` is set. A layout size under the floor never grows.
 */
export function fitFontSize(
  layout: number,
  floor: number,
  fits: (size: number) => boolean,
): SongFit {
  const top = Math.round(layout)
  if (fits(top)) return { layout: top, size: top, overflow: false }
  const min = Math.min(top, Math.round(floor))
  if (min >= top || !fits(min)) return { layout: top, size: min, overflow: true }
  // `lo` always fits and `top` never does.
  let lo = min
  let hi = top - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return { layout: top, size: lo, overflow: false }
}

/** The chip over the slide: "Layout 40 pt · Fitted to 36 pt". Null when nothing shrank. */
export function fitChip(fit: SongFit | null | undefined): string | null {
  if (!fit) return null
  if (fit.overflow) return `Layout ${fit.layout} pt · Too long at ${fit.size} pt`
  if (fit.size < fit.layout) return `Layout ${fit.layout} pt · Fitted to ${fit.size} pt`
  return null
}

// Words on the slide

/** "When We All Get to Heaven · Hymn 633". */
export function footerText(info: SongSlideInfo): string {
  return info.number != null ? `${info.title} · Hymn ${info.number}` : info.title
}

// Saved themes

/**
 * A theme saved before the Song designer, loaded from disk. Its hymns keep
 * the text area and padding it was made with until a layout is picked.
 */
export function keepOwnArea(theme: BroadcastTheme): BroadcastTheme {
  if (theme.song || theme.builtin) return theme
  return { ...theme, song: { ...defaultSongDesign(theme), ownArea: true } }
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback
}

/** A whole number of lines from 1 to 12, or null for no limit. */
function lineLimit(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null
  return Math.min(12, Math.max(1, Math.round(v)))
}

function layoutId(v: unknown): SongLayoutId | null {
  return typeof v === "string" && LAYOUT_IDS.has(v) ? (v as SongLayoutId) : null
}

/**
 * Bring a saved song look up to the current shape. An unknown layout falls
 * back to Centred. A chorus style without text is dropped, so choruses look
 * like verses again.
 */
export function normalizeSongDesign(
  raw: unknown,
  theme: BroadcastTheme,
): ThemeSongDesign | null | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== "object") return null
  const v = raw as Partial<ThemeSongDesign>
  const d = defaultSongDesign(theme)
  const c = v.chorus as Partial<ThemeSongDesign["chorus"] & object> | null | undefined
  const chorus =
    c && typeof c === "object" && c.text && typeof c.text === "object"
      ? {
          text: { ...theme.verseText, ...c.text },
          effect: c.effect && typeof c.effect === "object" ? c.effect : null,
          darkness:
            typeof c.darkness === "number" && Number.isFinite(c.darkness)
              ? Math.min(100, Math.max(0, c.darkness))
              : null,
        }
      : null
  return {
    layout: layoutId(v.layout) ?? d.layout,
    chorusLayout: layoutId(v.chorusLayout),
    autoFit: bool(v.autoFit, d.autoFit),
    footer: bool(v.footer, d.footer),
    verseTag: bool(v.verseTag, d.verseTag),
    chorusTag: bool(v.chorusTag, d.chorusTag),
    chorus,
    titleSlide: bool(v.titleSlide, d.titleSlide),
    linesPerSlide: lineLimit(v.linesPerSlide),
    ...(v.ownArea === true && { ownArea: true }),
  }
}
