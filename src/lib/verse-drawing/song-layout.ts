/** Works out where a hymn slide's words, title and tag go. */
import type { VerseRenderData, BroadcastTheme, RenderOptions } from "@/types/broadcast"
import {
  splitColumns,
  songDesignOf,
  songBoxes,
  songSlideTheme,
  songBoxesFor,
  fitFontSize,
  SONG_MIN_PT,
  layoutFor,
  footerText,
  isChorusKind,
  type SongRect,
  type SongFit,
} from "../song-style"
import { applyTextTransform, resolveTextTransform, fontOf, wrapText } from "./words"
import { buildScaledTheme } from "./theme-scale"
import {
  columnLayout,
  alignY,
  resolveVerticalAlign,
  type VerseLayoutRect,
  type VerseLayoutMetrics,
  type SongMetrics,
} from "./layout"
import { widestWord, measureVerseHeight } from "./measure"

// A hymn slide draws through the song look in the theme: the layout places
// the words, a chorus can take its own style, long verses shrink to fit
// (never below SONG_MIN_PT), and the title runs along the bottom. Fitting is
// worked out on the design size, so the Song designer and the output pick the
// same size at any scale.

/** The title line runs at this share of the title size. */
export const FOOTER_SIZE = 0.6
/** The section tag runs at this share of the title size. */
export const TAG_SIZE = 0.5

function scaleRect(r: SongRect, k: number): VerseLayoutRect {
  return { x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k }
}

/** The words to draw: with Two columns, the second half of the lines becomes the right column. */
function songLyrics(verse: VerseRenderData, columns: 1 | 2): VerseRenderData {
  if (columns === 1 || verse.secondary) return verse
  const text = verse.segments.map((s) => s.text).join("\n")
  const [left, right] = splitColumns(text)
  if (!right) return verse
  return { ...verse, segments: [{ text: left }], secondary: { segments: [{ text: right }] } }
}

export function titleOf(theme: BroadcastTheme, text: string): string {
  const ref = theme.reference
  return applyTextTransform(
    ref.uppercase ? text.toUpperCase() : text,
    resolveTextTransform(ref.textTransform),
  )
}

/** The title slide's title runs at this many times the title size. */
const TITLE_SLIDE_SIZE = 2.2

/**
 * The title slide: "HYMN 633" over the title, centred, in the title style.
 * It keeps its own layout whatever layout the verses use.
 */
function computeTitleMetrics(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const info = verse.song!
  const design = songDesignOf(theme)
  const k = options?.scale ?? 1
  const { width: W, height: H } = theme.resolution
  const boxes = songBoxes("centred", W, H, design.footer)
  const scaledTheme = buildScaledTheme(theme, k)
  const dx = (options?.offsetX ?? 0) + scaledTheme.layout.offsetX
  const dy = (options?.offsetY ?? 0) + scaledTheme.layout.offsetY
  const area = scaleRect(boxes.lyrics, k)
  area.x += dx
  area.y += dy
  const ref = scaledTheme.reference
  const size = ref.fontSize * TITLE_SLIDE_SIZE
  const small = ref.fontSize * TAG_SIZE * 1.2
  ctx.save()
  ctx.font = fontOf(ref, size, "sans-serif")
  const lines = wrapText(ctx, titleOf(scaledTheme, info.title), area.width * 0.85)
  let widest = 1
  for (const line of lines) widest = Math.max(widest, ctx.measureText(line).width)
  ctx.restore()
  const lineH = size * 1.15
  const gap = small * 1.6
  const blockH = small + gap + lines.length * lineH
  const top = area.y + Math.max(0, (area.height - blockH) / 2)
  const cx = area.x + area.width / 2
  const width = Math.min(area.width, widest)
  const referenceRect: VerseLayoutRect = {
    x: cx - width / 2,
    y: top + small + gap,
    width,
    height: lines.length * lineH,
  }
  return {
    scaledTheme,
    textAreaRect: area,
    textRect: area,
    referenceRect,
    verseRect: null,
    song: {
      layout: "centred",
      fit: null,
      lyrics: verse,
      band: null,
      column: null,
      bar: null,
      footer: scaleRect(boxes.footer, k),
      columnText: null,
      tag: null,
      title: {
        number: info.number != null ? `HYMN ${info.number}` : "HYMN",
        numberY: top,
        lines,
        size,
        x: cx,
      },
      theme,
    },
  }
}

/** A hymn slide's words placed in its layout, on the design size, and a test of a size. */
function placeSongWords(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
) {
  const theme = songSlideTheme(original, verse)
  const design = songDesignOf(theme)
  const boxes = songBoxesFor(theme, verse)
  const lyrics = songLyrics(verse, boxes.columns)
  const align = theme.verseText.horizontalAlign ?? boxes.align
  const placed: BroadcastTheme = {
    ...theme,
    layout: { ...theme.layout, textAlign: boxes.align },
    verseText: { ...theme.verseText, horizontalAlign: align },
  }
  const at = (size: number) => ({ ...placed, verseText: { ...placed.verseText, fontSize: size } })
  // A line wraps between words, so only a word wider than its column runs
  // past the edge. Two columns each get half the box.
  const across = lyrics.secondary
    ? columnLayout(0, boxes.lyrics.width).columnWidth
    : boxes.lyrics.width
  const widest = (size: number) =>
    Math.max(
      widestWord(ctx, at(size), lyrics.segments, size),
      lyrics.secondary ? widestWord(ctx, at(size), lyrics.secondary.segments, size) : 0,
    )
  const fitsDown = (size: number) =>
    measureVerseHeight(ctx, at(size), lyrics, boxes.lyrics.width).height <= boxes.lyrics.height
  // Height first. At a big size it is the one that fails, and it spares
  // measuring every word.
  const fits = (size: number) => fitsDown(size) && widest(size) <= across + 0.5
  /** `size`, or smaller where a word would run past the edge, such as a long word at a big Word size. */
  const acrossSize = (size: number) => {
    for (let i = 0; i < 3; i++) {
      const w = widest(size)
      if (w <= across + 0.5) break
      size = Math.floor((size * across) / w)
    }
    return size
  }
  // Word size in Settings makes the words bigger than the theme's own.
  const want = Math.round(theme.verseText.fontSize * boxes.sizeFactor * (verse.textScale ?? 1))
  return { theme, design, boxes, lyrics, align, placed, fits, fitsDown, acrossSize, want }
}

/** A hymn slide's words placed in its layout and fitted, on the design size. */
function fitSongWords(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
) {
  const placed = placeSongWords(ctx, original, verse)
  const { design, fits, acrossSize, want } = placed
  let fit: SongFit
  if (design.autoFit) fit = fitFontSize(want, SONG_MIN_PT, fits)
  else {
    // A fixed size still gives way to a word too wide to draw whole, and to
    // words too tall for the box that no further slide could take, such as
    // one line in a lower third at a big Word size.
    const size = acrossSize(want)
    fit = fits(size)
      ? { layout: want, size, overflow: false }
      : { ...fitFontSize(size, SONG_MIN_PT, fits), layout: want }
  }
  return { ...placed, fit }
}

/**
 * Whether a hymn slide's words fit `theme` at `share` of their full size or
 * bigger, measured once on the design size. The renderer shrinks words to the
 * largest size that fits, down to {@link SONG_MIN_PT}, so they land at that
 * share or more exactly when it fits. Null on a title slide or anything that
 * isn't a hymn. Song slides use it to decide when a section needs another
 * slide.
 */
export function songWordsReach(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  share: number,
): boolean | null {
  if (!verse.song || verse.song.kind === "title") return null
  const { design, fitsDown, want } = placeSongWords(ctx, theme, verse)
  // Only the height counts here. A word too wide for the box draws smaller
  // on any slide it lands on, so splitting around it gains nothing, and
  // judging it would cut a line into tiny pieces at a very big size.
  if (!design.autoFit) return fitsDown(want)
  return fitsDown(Math.max(Math.round(want * share), Math.min(want, Math.round(SONG_MIN_PT))))
}

export function computeSongMetrics(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const info = verse.song!
  if (info.kind === "title") return computeTitleMetrics(ctx, original, verse, options)
  // Fit on the design size.
  const { theme, design, boxes, lyrics, align, placed, fit } = fitSongWords(ctx, original, verse)
  const layout = layoutFor(design, verse)
  const k = options?.scale ?? 1
  const { width: W, height: H } = theme.resolution

  const scaledTheme = buildScaledTheme(
    { ...placed, verseText: { ...placed.verseText, fontSize: fit.size } },
    k,
  )
  const dx = (options?.offsetX ?? 0) + scaledTheme.layout.offsetX
  const dy = (options?.offsetY ?? 0) + scaledTheme.layout.offsetY
  const area = scaleRect(boxes.lyrics, k)
  area.x += dx
  area.y += dy

  const block = measureVerseHeight(ctx, scaledTheme, lyrics, area.width)
  const anchor = theme.layout.anchor
  const room = area.height - block.height
  // The theme's own area places the words the way it always did.
  const top =
    room <= 0
      ? area.y
      : design.ownArea
        ? alignY(
            resolveVerticalAlign(theme.verseText.verticalAlign ?? theme.reference.verticalAlign),
            area.y,
            area.height,
            block.height,
          )
        : anchor.startsWith("top")
          ? area.y
          : anchor.startsWith("bottom")
            ? area.y + room
            : area.y + room / 2
  const blockW = Math.min(area.width, block.maxLineWidth)
  const left =
    align === "center"
      ? area.x + (area.width - blockW) / 2
      : align === "right"
        ? area.x + area.width - blockW
        : area.x
  const verseRect: VerseLayoutRect = { x: left, y: top, width: blockW, height: block.height }

  const ref = scaledTheme.reference
  const footer = scaleRect(boxes.footer, k)
  const footerSize = ref.fontSize * FOOTER_SIZE
  let referenceRect: VerseLayoutRect | null = null
  let columnText: SongMetrics["columnText"] = null
  const column = boxes.column ? scaleRect(boxes.column, k) : null
  ctx.save()
  if (column) {
    const pad = W * 0.05 * k
    const x = column.x + pad
    const width = column.width - pad * 2
    ctx.font = fontOf(ref, ref.fontSize, "sans-serif")
    const title = wrapText(ctx, titleOf(scaledTheme, info.title), width)
    const lineH = ref.fontSize * 1.2
    const numberSize = ref.fontSize * TAG_SIZE
    const titleY = H * 0.05 * k * 2 + numberSize * 1.8
    columnText = {
      number: info.number != null ? `HYMN ${info.number}` : "HYMN",
      title,
      label: info.label,
      x,
      width,
    }
    let widest = 1
    for (const line of title) widest = Math.max(widest, ctx.measureText(line).width)
    referenceRect = {
      x,
      y: titleY,
      width: Math.min(width, widest),
      height: title.length * lineH,
    }
  } else if (design.footer) {
    ctx.font = fontOf(ref, footerSize, "sans-serif")
    const text = titleOf(scaledTheme, footerText(info))
    const width = Math.min(footer.width * 0.6, Math.max(1, ctx.measureText(text).width))
    referenceRect = {
      x: footer.x,
      y: footer.y + footer.height - footerSize * 1.2,
      width,
      height: footerSize * 1.2,
    }
  }
  let tag: SongMetrics["tag"] = null
  const chorus = isChorusKind(info.kind)
  if (chorus ? design.chorusTag : design.verseTag) {
    const size = ref.fontSize * TAG_SIZE
    ctx.font = fontOf({ ...ref, fontWeight: 600 }, size, "sans-serif")
    const w = ctx.measureText(info.label).width + size * 1.2
    const h = size * 1.7
    tag = {
      text: info.label,
      rect: { x: W * k * 0.95 - w, y: H * k * 0.05, width: w, height: h },
    }
  }
  ctx.restore()

  const bar = boxes.bar
    ? { x: area.x - W * 0.03 * k, y: verseRect.y, width: Math.max(2, 6 * k), height: block.height }
    : null

  return {
    scaledTheme,
    textAreaRect: area,
    textRect: area,
    referenceRect,
    verseRect,
    song: {
      layout,
      fit,
      lyrics,
      band: boxes.band ? scaleRect(boxes.band, k) : null,
      column,
      bar,
      footer,
      columnText,
      tag,
      title: null,
      theme,
    },
  }
}
