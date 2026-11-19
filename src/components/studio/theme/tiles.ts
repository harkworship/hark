/**
 * What the Song designer's tiles draw: one hymn line in type big enough to
 * read at tile size. Layout tiles put it on a dark patch. Look tiles show it
 * on the look's own background.
 */
import type { BroadcastTheme } from "@/types/broadcast"
import { bilingualRenderData } from "@/lib/hymn-pairing"
import { songDesignOf } from "@/lib/song-style"
import { SAMPLE_HYMN } from "./hymn"

export const TILE_LINE = "Sing the wondrous love of Jesus,"
const TILE_HYMN = { ...SAMPLE_HYMN, sections: [] }
const tileVerse = (lines: string) =>
  bilingualRenderData(
    TILE_HYMN,
    { position: 1, label: "Verse 1", kind: "verse", text: lines },
    "primary",
    null,
  )
export const TILE_ONE = tileVerse(TILE_LINE)
export const TILE_TWO = tileVerse(`${TILE_LINE}\nIn the mansions bright and blessed`)

/**
 * A layout tile's theme: the look with big words on a dark patch, so the
 * line reads at tile size. The words shrink to fit their box.
 */
export function layoutTileTheme(t: BroadcastTheme): BroadcastTheme {
  return {
    ...t,
    verseText: { ...t.verseText, fontSize: 150 },
    textBox: t.textBox.enabled
      ? { ...t.textBox, opacity: Math.max(t.textBox.opacity, 0.45) }
      : { enabled: true, color: "#000000", opacity: 0.45, borderRadius: 24, padding: 36 },
    song: { ...songDesignOf(t), autoFit: true },
  }
}

/**
 * A look tile's theme: the look's background, font and colours, with the line
 * centred and big. The footer and tags would be too small to read, so they go.
 */
export function lookTileTheme(t: BroadcastTheme): BroadcastTheme {
  return {
    ...t,
    verseText: { ...t.verseText, fontSize: 210 },
    song: {
      ...songDesignOf(t),
      layout: "centred",
      footer: false,
      verseTag: false,
      chorusTag: false,
      autoFit: true,
    },
  }
}
