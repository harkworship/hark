/**
 * What the Song designer's tiles draw: one hymn line in type big enough to
 * read at tile size. Layout tiles put it on a dark patch. Look tiles show it
 * on the look's own background, with a smaller chorus line under it in the
 * look's chorus style.
 */
import type { BroadcastTheme } from "@/types/broadcast"
import { bilingualRenderData } from "@/lib/hymn-pairing"
import { songDesignOf } from "@/lib/song-style"
import { SAMPLE_HYMN } from "./hymn"

export const TILE_LINE = "Sing the wondrous love of Jesus,"
export const TILE_CHORUS_LINE = "When we all get to heaven"
const TILE_HYMN = { ...SAMPLE_HYMN, sections: [] }
const tileVerse = (lines: string, kind: "verse" | "chorus" = "verse") =>
  bilingualRenderData(
    TILE_HYMN,
    { position: 1, label: kind === "chorus" ? "Chorus" : "Verse 1", kind, text: lines },
    "primary",
    null,
  )
/** The words every layout tile shows, short enough to read at tile size. */
export const TILE_ONE = tileVerse(TILE_LINE)
export const TILE_TWO = tileVerse(`${TILE_LINE}\nIn the mansions bright and blessed`)
export const TILE_CHORUS = tileVerse(TILE_CHORUS_LINE, "chorus")

/**
 * Sizes for the look tiles, which use the Large centred box for its width.
 * That layout draws words at 1.25 times their size, so these come out at
 * 180 pt for the main line and 120 pt for the chorus line.
 */
const LOOK_LINE_PT = 144
const LOOK_CHORUS_PT = 96

/**
 * A layout tile's theme: the look with big words on a dark patch, so the
 * line reads at tile size. The words shrink to fit their box. Logos, shapes
 * and the label are too small to read on a tile, so they go.
 */
export function layoutTileTheme(t: BroadcastTheme): BroadcastTheme {
  return {
    ...t,
    overlays: [],
    label: null,
    layers: undefined,
    verseText: { ...t.verseText, fontSize: 150 },
    textBox: t.textBox.enabled
      ? { ...t.textBox, opacity: Math.max(t.textBox.opacity, 0.45) }
      : { enabled: true, color: "#000000", opacity: 0.45, borderRadius: 24, padding: 36 },
    song: { ...songDesignOf(t), autoFit: true },
  }
}

/**
 * A look tile's theme: the look's background, font and colours, with the line
 * big and from the top. The footer and tags would be too small to read, so
 * they go.
 */
export function lookTileTheme(t: BroadcastTheme): BroadcastTheme {
  return {
    ...t,
    verseText: { ...t.verseText, fontSize: LOOK_LINE_PT },
    layout: { ...t.layout, anchor: "top-center", offsetX: 0, offsetY: 0 },
    song: {
      ...songDesignOf(t),
      layout: "large-centred",
      chorusLayout: null,
      footer: false,
      verseTag: false,
      chorusTag: false,
      autoFit: true,
      ownArea: undefined,
    },
  }
}

/**
 * The tile's chorus line: drawn over the tile with `TILE_CHORUS`, smaller and
 * along the bottom, in the look's chorus style, or its verse style when
 * choruses look like verses.
 */
export function lookChorusTileTheme(t: BroadcastTheme): BroadcastTheme {
  const tile = lookTileTheme(t)
  const design = songDesignOf(tile)
  const small = (v: BroadcastTheme["verseText"]) => ({ ...v, fontSize: LOOK_CHORUS_PT })
  return {
    ...tile,
    verseText: small(tile.verseText),
    layout: { ...tile.layout, anchor: "bottom-center" },
    song: {
      ...design,
      chorus: design.chorus ? { ...design.chorus, text: small(design.chorus.text) } : null,
    },
  }
}
