import { use, useDeferredValue, useState } from "react"
import { booksOf, chapterOf, useBooksFailed, useChapterFailed } from "@/search/data"
import {
  bookLabel,
  pickLabel,
  pickerStep,
  versesBetween,
  type PickerStep,
} from "@/lib/bible-reference"
import { useSearch } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import type { Book, Verse } from "@/types"

export const couldntRead = (abbreviation: string) =>
  `Hark couldn't read ${abbreviation || "this Bible"}. Try again.`

/** Where verse n sits among the tiles, or -1. A translation can leave verses out. */
export function tileOf(verses: Verse[], n: number): number {
  return verses.findIndex((v) => v.verse === n)
}

/** Which grid a step shows. The grid cursor belongs to one. */
export function stepKeyOf(step: PickerStep, text: string): string {
  return step.kind === "books"
    ? `b|${text.trim().toLowerCase()}`
    : step.kind === "chapters"
      ? `c|${step.book.book_number}`
      : `v|${step.book.book_number}:${step.chapter}`
}

/** The book tiles in grid order, Old Testament first. */
export function bookTiles(books: Book[]): Book[] {
  return [
    ...books.filter((b) => b.testament === "OT"),
    ...books.filter((b) => b.testament === "NT"),
  ]
}

/** The verses a step has picked. A range that runs past the chapter picks none. */
export function pickedIn(step: PickerStep, verses: Verse[]): Verse[] {
  if (step.kind !== "verses" || step.from == null) return []
  return versesBetween(verses, step.from, step.to ?? step.from)
}

/**
 * Where the picker is: the field's text, the step it reads as, and the tiles
 * and verses that step shows.
 */
export function usePicker() {
  const translations = useBibleStore((s) => s.translations)
  const liveTranslation = useBibleStore((s) => s.activeTranslationId)
  const reference = useSearch((s) => s.reference)
  // The field shows each key at once. The grids follow a beat behind, keeping
  // the last grid up while a new chapter loads instead of blanking.
  const shown = useDeferredValue(reference)
  const translationId = useDeferredValue(liveTranslation)
  const pending = shown !== reference || translationId !== liveTranslation

  const books = use(booksOf(translationId))
  const step = pickerStep(shown, books)
  const verses =
    step.kind === "verses" ? use(chapterOf(translationId, step.book.book_number, step.chapter)) : []
  const picked = pickedIn(step, verses)
  const abbreviation = translations.find((t) => t.id === translationId)?.abbreviation ?? ""
  const booksFailed = useBooksFailed(translationId)
  const versesFailed = useChapterFailed(
    translationId,
    step.kind === "verses" ? step.book.book_number : undefined,
    step.kind === "verses" ? step.chapter : undefined,
  )

  // The grid cursor belongs to one step. A new step starts it at the top.
  const [cursor, setCursor] = useState({ key: "", i: 0 })
  // In the verses grid, the end of the pick that Shift moves.
  const [end, setEnd] = useState({ key: "", n: 0 })

  const stepKey = stepKeyOf(step, shown)
  const at = cursor.key === stepKey ? cursor.i : 0
  // In the verses grid, the end of the pick the arrows move: the one moved
  // last, while it is still an end of the pick in the field.
  const pickTo = step.kind === "verses" ? (step.to ?? step.from) : undefined
  const moving =
    step.kind !== "verses" || step.from == null
      ? undefined
      : end.key === stepKey && (end.n === step.from || end.n === pickTo)
        ? end.n
        : pickTo

  const tiles = step.kind === "books" ? bookTiles(step.books) : []
  const ot = tiles.filter((b) => b.testament === "OT")
  const nt = tiles.filter((b) => b.testament === "NT")

  return {
    translations,
    liveTranslation,
    reference,
    shown,
    translationId,
    pending,
    books,
    step,
    verses,
    picked,
    abbreviation,
    booksFailed,
    versesFailed,
    stepKey,
    at,
    moving,
    tiles,
    ot,
    nt,
    setCursor,
    setEnd,
  }
}

export type Picker = ReturnType<typeof usePicker>

/** What the picker says about itself: the active tile, the status line and the pick. */
export function pickerStatus(p: Picker) {
  const { reference, translationId, liveTranslation, pending, books, step, verses, picked } = p
  const { abbreviation, booksFailed, versesFailed, at, moving, tiles } = p
  // Only a tile that is on screen can be the active one.
  const activeIndex =
    step.kind === "verses"
      ? moving != null
        ? tileOf(verses, moving)
        : -1
      : at < (step.kind === "books" ? tiles.length : step.book.chapters)
        ? at
        : -1
  const activeTile = activeIndex >= 0 ? `pick-${activeIndex}` : undefined
  // When no grid is up, say why once in the status line, and don't point the
  // field at a grid. The text stays the same while the typing goes on, so it
  // is read out once. The visible copy is hidden from screen readers.
  const empty =
    step.kind === "books"
      ? books.length === 0
        ? booksFailed
          ? couldntRead(abbreviation)
          : "No Bible is installed yet. Add one in Settings."
        : tiles.length === 0
          ? "No book matches. Type a book, like John, or a reference, like John 3:16."
          : null
      : step.kind === "verses" && verses.length === 0
        ? versesFailed
          ? couldntRead(abbreviation)
          : `${bookLabel(step.book.name)} has ${step.book.chapters} ${step.book.chapters === 1 ? "chapter" : "chapters"} in ${abbreviation || "this Bible"}.`
        : null
  // A grid is open whenever one is on screen, so the field's expanded state
  // changes only when the grid shows or goes. While it lags behind the field
  // it is inert, so the field does not point into it, and the status line
  // says which chapter is on its way.
  const listOpen = empty == null
  const gridUp = listOpen && !pending
  const ahead = pending ? pickerStep(reference, books) : step
  const loadingChapter =
    pending &&
    ahead.kind === "verses" &&
    (step.kind !== "verses" ||
      step.book.book_number !== ahead.book.book_number ||
      step.chapter !== ahead.chapter ||
      translationId !== liveTranslation)
      ? `Loading ${bookLabel(ahead.book.name)} ${ahead.chapter}`
      : null
  const pickName =
    step.kind === "verses" && picked.length > 0
      ? pickLabel(step.book, step.chapter, picked[0]!.verse, picked.at(-1)!.verse)
      : null
  return { activeTile: gridUp ? activeTile : undefined, empty, listOpen, loadingChapter, pickName }
}
