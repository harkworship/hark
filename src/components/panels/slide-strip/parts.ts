/** The words that name a slide, a verse and their place. */
import type { Verse, ScheduleSlide, ScheduleItem } from "@/types"
import { scheduleActions } from "@/stores"
import { slideTitle } from "@/components/studio/slides/ops"
import { summaryLabel } from "@/engine/summary-deck"
import type { Side, Part } from "./side"

export function partsOf(chapter: Verse[] | null, slides: ScheduleSlide[], side: Side): Part[] {
  if (chapter) return chapterParts(chapter, side)
  return slideParts(
    slides,
    side === "preview"
      ? (index) => ({
          go: () => scheduleActions.previewSlide(index),
          show: () => scheduleActions.showSlide(index),
        })
      : (index) => ({ go: () => scheduleActions.selectSlide(index) }),
  )
}

export function chapterPage(slides: ScheduleSlide[], index: number) {
  return slides.length > 1 && slides[index]
    ? { pageLabel: `part ${index + 1} of ${slides.length}`, pageWords: wordsOf(slides[index]) }
    : undefined
}

/** Parts of a slide list. Songs lead with the stanza's label, decks with a thumbnail. */
function slideParts(
  slides: ScheduleSlide[],
  act: (i: number) => Pick<Part, "go" | "show">,
): Part[] {
  return slides.map((slide, i) => {
    const words = wordsOf(slide)
    if (slide.slide) {
      const title = slideTitle(slide.slide.elements)
      return {
        key: slide.id,
        label: String(i + 1),
        words: title === "Untitled" ? slide.label : title,
        thumb: slide.slide,
        ...act(i),
      }
    }
    // A passage page goes by the verses on it.
    const numbers = slide.render.segments.flatMap((s) => (s.verseNumber ? [s.verseNumber] : []))
    const label =
      slide.render.song || numbers.length === 0
        ? slide.label
        : numbers.length === 1
          ? String(numbers[0])
          : `${numbers[0]}–${numbers[numbers.length - 1]}`
    return { key: slide.id, label, words, ...act(i) }
  })
}

const chapterRows = {
  preview: new WeakMap<Verse[], Part[]>(),
  screen: new WeakMap<Verse[], Part[]>(),
}

/**
 * Parts of a chapter, one per verse. They are made once per chapter and side,
 * so a step through a long chapter redraws only the rows whose state changed.
 */
function chapterParts(chapter: Verse[], side: Side): Part[] {
  let parts = chapterRows[side].get(chapter)
  if (!parts) {
    parts = chapter.map((v) => ({
      key: `v${v.verse}`,
      label: String(v.verse),
      words: v.text,
      ...(side === "preview"
        ? {
            go: () => scheduleActions.previewChapterVerse(v),
            show: () => scheduleActions.showChapterVerse(v),
          }
        : { go: () => scheduleActions.liveChapterVerse(v) }),
    }))
    chapterRows[side].set(chapter, parts)
  }
  return parts
}

/**
 * The row of a chapter that holds `verse`, or -1. A verse shown from a heard
 * card whose full text could not load has other words than the chapter's, so
 * it marks no row: the row would name words the frame does not hold.
 */
export function chapterAt(chapter: Verse[], verse: Verse, inFrame: boolean): number {
  const at = chapter.findIndex((v) => v.verse === verse.verse)
  return inFrame && at >= 0 && chapter[at]!.text === verse.text ? at : -1
}

/** A part's words on one line: a song's first line, a passage's text. */
function wordsOf(slide: ScheduleSlide): string {
  if (slide.media) return slide.media.name
  const text = slide.render.segments.map((s) => s.text).join(" ")
  const first = slide.render.song ? text.split("\n").find((l) => l.trim()) : text
  return (first ?? text).replace(/\s+/g, " ").trim() || slide.render.reference
}

/** What the item is called: a reference, a title or a file name. */
export function nameOf(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/** The header's title. A verse read on through its chapter goes by the chapter. */
export function titleOf(item: ScheduleItem, chapter: Verse[] | null): string {
  if (chapter && item.kind === "scripture") {
    const book = item.reference.match(/^(.*\S)\s+\d+:\d+/)?.[1] ?? item.verses[0]!.book_name
    return `${book} ${item.verses[0]!.chapter}`
  }
  return nameOf(item)
}

/** The word the line at the end of an item names it by. */
export function kindWord(item: ScheduleItem, chapter: Verse[] | null): string {
  if (chapter) return "chapter"
  if (item.kind === "song") return "song"
  if (item.kind === "presentation") return "deck"
  return "passage"
}

/** Where the outlined part is: "Slide 2 of 4", "Verse 17 of 35". */
export function placeOf(
  item: ScheduleItem,
  slides: ScheduleSlide[],
  at: number,
  chapter: Verse[] | null,
  pageLabel: string | undefined,
): string {
  if (chapter) {
    const verse = chapter[at]
    if (!verse) return ""
    // A long verse can take more than one page. Say which one is up.
    const part = pageLabel ? ` · ${pageLabel}` : ""
    return `Verse ${verse.verse} of ${chapter.length}${part}`
  }
  if (at < 0) return ""
  const of = `${at + 1} of ${slides.length}`
  if (item.kind === "presentation") return summaryLabel(slides[at]?.slide?.id) ?? `Slide ${of}`
  if (item.kind === "song") {
    // "Verse 2 of 4" while every part is a verse, else the label and the count.
    const label = slides[at]!.label
    const allVerses = slides.every((s, i) => s.label === `Verse ${i + 1}`)
    return allVerses ? `Verse ${of}` : `${label} · ${of}`
  }
  const first = slides[at]!.render.segments.find((s) => s.verseNumber)?.verseNumber
  return first ? `Verse ${first} · ${of}` : of
}
