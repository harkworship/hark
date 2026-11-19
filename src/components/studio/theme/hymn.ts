/**
 * The hymn the Song designer shows: one from the operator's hymnals, or a
 * built-in public domain sample when no hymnal can be read. Its slides are
 * the stage's samples, made the same way the output makes hymn slides.
 */
import type { Song } from "@/types"
import { sectionToRenderData } from "@/lib/hymn-pairing"
import { isChorusKind } from "@/lib/song-style"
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
 * One sample per slide, in the order the output shows them. The sample hymn
 * carries its words credit; hymnal songs have none to show.
 */
export function hymnSlides(song: Song, sample = false): Sample[] {
  return song.sections.map((section, i) => {
    const verse = sectionToRenderData(song, section)
    if (sample && verse.song) verse.song = { ...verse.song, credit: SAMPLE_CREDIT }
    return {
      id: `${song.hymnalSlug}:${song.id}:${i}`,
      name: `${i + 1} · ${section.label}`,
      chip: section.label,
      verse,
    }
  })
}

export const SAMPLE_SLIDES = hymnSlides(SAMPLE_HYMN, true)

/** The first slide of a kind, or -1. */
export function firstSlide(samples: Sample[], chorus: boolean): number {
  return samples.findIndex((s) => isChorusKind(s.verse.song?.kind) === chorus)
}
