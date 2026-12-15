/**
 * The hymn the Song designer shows: one from the operator's hymnals, or a
 * built-in public domain sample when no hymnal can be read. Its slides are
 * the stage's samples, made the same way the output makes hymn slides.
 */
import type { Song } from "@/types"
import { isChorusKind } from "@/lib/song-style"
import type { BroadcastTheme } from "@/types/broadcast"
import { buildSongSlides, songSlideRules } from "@/lib/song-slides"
import { makeSongFits } from "@/lib/measure-canvas"
import { adaptThemeToScreen, type ScreenSize } from "@/lib/screen-geometry"
import { useSettingsStore } from "@/stores/settings-store"
import type { Sample } from "./samples"

/** "When We All Get to Heaven", Eliza E. Hewitt, 1898. Public domain. */
export const SAMPLE_HYMN: Song = {
  id: 0,
  number: 633,
  title: "When We All Get to Heaven",
  collection: "Sample",
  hymnalSlug: "sample",
  sections: [
    {
      position: 1,
      label: "Verse 1",
      kind: "verse",
      text: "Sing the wondrous love of Jesus,\nSing His mercy and His grace;\nIn the mansions bright and blessed\nHe'll prepare for us a place.",
    },
    {
      position: 2,
      label: "Chorus",
      kind: "chorus",
      text: "When we all get to heaven,\nWhat a day of rejoicing that will be!\nWhen we all see Jesus,\nWe'll sing and shout the victory!",
    },
    {
      position: 3,
      label: "Verse 2",
      kind: "verse",
      text: "While we walk the pilgrim pathway,\nClouds will overspread the sky;\nBut when trav'ling days are over,\nNot a shadow, not a sigh.",
    },
    {
      position: 4,
      label: "Verse 3",
      kind: "verse",
      text: "Let us then be true and faithful,\nTrusting, serving every day;\nJust one glimpse of Him in glory\nWill the toils of life repay.",
    },
    {
      position: 5,
      label: "Verse 4",
      kind: "verse",
      text: "Onward to the prize before us!\nSoon His beauty we'll behold;\nSoon the pearly gates will open;\nWe shall tread the streets of gold.",
    },
  ],
}

const SAMPLE_CREDIT = "Words: Eliza E. Hewitt · Public domain"

/**
 * One sample per slide, in the order the output shows them, built by the
 * same function as the output with the theme's slide rules. A section too
 * long to read on a screen of `size` splits as it would on that screen, with
 * Keep words large as Settings has it. The sample hymn carries its words
 * credit; hymnal songs have none to show.
 */
export function hymnSlides(
  song: Song,
  sample = false,
  theme?: BroadcastTheme | null,
  size?: ScreenSize,
  large = useSettingsStore.getState().keepWordsLarge,
): Sample[] {
  const slides = buildSongSlides(
    {
      song,
      sections: song.sections,
      id: `${song.hymnalSlug}:${song.id}`,
      credit: sample ? SAMPLE_CREDIT : undefined,
    },
    songSlideRules(theme),
    theme ? makeSongFits(adaptThemeToScreen(theme, size), large) : undefined,
  )
  return slides.map((slide, i) => ({
    id: slide.id,
    name: `${i + 1} · ${slide.label}`,
    chip: slide.label,
    verse: slide.render,
    section: slide.section,
  }))
}

export const SAMPLE_SLIDES = hymnSlides(SAMPLE_HYMN, true)

/** The first slide of a kind, or -1. The title slide is neither. */
export function firstSlide(samples: Sample[], chorus: boolean): number {
  return samples.findIndex(
    (s) => s.verse.song?.kind !== "title" && isChorusKind(s.verse.song?.kind) === chorus,
  )
}
