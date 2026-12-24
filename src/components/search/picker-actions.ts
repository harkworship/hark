import { island } from "@/engine/island"
import { addVerses, sendVerses } from "@/search/actions"
import { booksOf, chapterFailed, chapterOf, retryChapter } from "@/search/data"
import { gridMove, pickLabel, pickerStep, referenceText } from "@/lib/bible-reference"
import { search } from "@/search/store"
import type { Book, Verse } from "@/types"

import { bookTiles, pickedIn, stepKeyOf, tileOf, type Picker } from "./picker-state"

const BOOK_COLS = 7
const NUMBER_COLS = 15

/** What a tile or a Back button does to the reference in the field. */
export function pickerMoves(p: Picker) {
  const { books, step, verses, pending, stepKey, moving, setCursor, setEnd } = p

  // The grid and its buttons show the field as it was a beat ago. Acting on
  // them now would act on that, not on what the field says.
  function goTo(text: string, next?: { key: string; i: number }) {
    if (pending) return
    search.setReference(text)
    if (next) setCursor(next)
  }

  function openBook(book: Book) {
    goTo(referenceText(book))
  }
  function openChapter(book: Book, chapter: number) {
    goTo(referenceText(book, chapter))
  }
  function backToBooks(book: Book) {
    const i = books.findIndex((b) => b.book_number === book.book_number)
    goTo("", { key: "b|", i: Math.max(i, 0) })
  }
  function backToChapters(book: Book, chapter: number) {
    // A typed chapter may be past the end of the book.
    const i = Math.max(Math.min(chapter, book.chapters) - 1, 0)
    goTo(referenceText(book), { key: `c|${book.book_number}`, i })
  }

  /** Pick verse n alone, or stretch the pick to it with Shift. */
  function pickVerse(n: number, extend: boolean) {
    if (step.kind !== "verses" || pending) return
    const key = stepKey
    if (extend && step.from != null && moving != null) {
      const to = step.to ?? step.from
      const anchor = moving === to ? step.from : to
      search.setReference(
        referenceText(step.book, step.chapter, Math.min(anchor, n), Math.max(anchor, n)),
      )
    } else {
      search.setReference(referenceText(step.book, step.chapter, n))
    }
    setEnd({ key, n })
    document.getElementById(`pick-${tileOf(verses, n)}`)?.scrollIntoView({ block: "nearest" })
  }

  return { openBook, openChapter, backToBooks, backToChapters, pickVerse }
}

/** Sends or adds the verses the field names. */
export function pickerCommit(p: Picker) {
  const { translations, liveTranslation, reference, books, step, stepKey, at, tiles } = p

  /**
   * Enter and the buttons read the live field, not the grid a beat behind, so
   * "John 3:16" then a quick Enter sends verse 16 and not verse 1. The chapter
   * may still be loading, so the pick returns nothing once `live` says the
   * window closed, the field changed or a newer action began. `names` are the
   * book names `text` is read in.
   */
  async function livePick(live: () => boolean, names: Book[], text: string): Promise<Verse[]> {
    const at = pickerStep(text, names)
    if (at.kind !== "verses" || at.from == null) return []
    const { book_number } = at.book
    let all = await chapterOf(liveTranslation, book_number, at.chapter)
    // Enter on a chapter that failed to load asks again now.
    if (chapterFailed(liveTranslation, book_number, at.chapter)) {
      all = await retryChapter(liveTranslation, book_number, at.chapter)
    }
    if (!live()) return []
    const bible = translations.find((t) => t.id === liveTranslation)?.abbreviation
    if (chapterFailed(liveTranslation, book_number, at.chapter)) {
      island.notify({
        tone: "warn",
        title: `Hark couldn't read ${bible || "this Bible"}. Try again.`,
      })
      return []
    }
    const got = pickedIn(at, all)
    if (got.length === 0) {
      const to = at.to ?? at.from
      // The chapter came from the live Bible, so the warning names it, not the grid's.
      island.notify({
        tone: "warn",
        title: `${pickLabel(at.book, at.chapter, Math.min(at.from, to), Math.max(at.from, to))} isn't in ${bible || "this Bible"}`,
      })
    }
    return got
  }

  async function send(live = search.begin(), names = books, text = reference) {
    const got = await livePick(live, names, text)
    if (got.length === 0) return
    sendVerses(got)
    search.close()
  }

  async function add(live = search.begin(), names = books, text = reference) {
    addVerses(await livePick(live, names, text))
  }

  /**
   * After a Bible switch, the field may be written in either Bible's book
   * names while the new ones load. Enter waits for the field to be written in
   * the new names and then reads it, unless it changed, the window closed or a
   * newer action began meanwhile. In a grid it opens the tile under the
   * cursor, as the grid shows it in the new names. A book is found by its
   * number, since the new Bible may lack books before it. If it lacks the
   * book itself, nothing opens. The grid may still show the field from before
   * the switch. Its cursor then points at another grid, so Enter opens the
   * first tile of the grid the field asks for.
   */
  async function enterOnceNamed(adding: boolean) {
    const under = step.kind === "books" ? tiles[at] : undefined
    const live = search.begin()
    await search.named()
    const names = await booksOf(liveTranslation)
    if (!live()) return
    const text = search.get().reference
    // The new Bible lacks the book, so the field was emptied. There is nothing to open.
    if (!text.trim() && reference.trim()) return
    const now = pickerStep(text, names)
    const sameGrid = stepKeyOf(now, text) === stepKey
    if (now.kind === "verses" && now.from != null)
      void (adding ? add(live, names, text) : send(live, names, text))
    else if (adding) return
    else if (now.kind === "chapters") {
      const i = sameGrid ? at : 0
      if (i < now.book.chapters) search.setReference(referenceText(now.book, i + 1))
    } else if (now.kind === "books") {
      const book = sameGrid
        ? under && names.find((b) => b.book_number === under.book_number)
        : bookTiles(now.books)[0]
      if (book) search.setReference(referenceText(book))
    }
  }

  return { send, add, enterOnceNamed }
}

type Moves = ReturnType<typeof pickerMoves>
type Commit = ReturnType<typeof pickerCommit>

/** Enter sends the pick, or opens the tile under the cursor. */
function onEnter(p: Picker, moves: Moves, commit: Commit, adding: boolean) {
  const { reference, books, translationId, liveTranslation, pending, step, tiles, at } = p
  const live = pickerStep(reference, books)
  const hasPick = live.kind === "verses" && live.from != null
  // The add key only adds. With no verse picked it does nothing.
  if (hasPick) void (adding ? commit.add() : commit.send())
  else if (translationId !== liveTranslation) void commit.enterOnceNamed(adding)
  else if (adding) return
  // Enter on a typed chapter picks it, and the keys go on to its verse.
  else if (live.kind === "verses") search.setReference(referenceText(live.book, live.chapter))
  else if (pending) return
  else if (step.kind === "books" && tiles[at]) moves.openBook(tiles[at])
  else if (step.kind === "chapters" && at < step.book.chapters) moves.openChapter(step.book, at + 1)
}

/** The verse tile an arrow, Home or End lands on from verse `moving`. */
function tileBeside(verses: Verse[], moving: number, key: string): number | null {
  const i = tileOf(verses, moving)
  // A verse the chapter lacks sits in a gap. An arrow lands on the tile beside it.
  const after = verses.findIndex((v) => v.verse > moving)
  const ahead = after < 0 ? verses.length - 1 : after
  const behind = Math.max((after < 0 ? verses.length : after) - 1, 0)
  const forward = key === "ArrowRight" || key === "ArrowDown"
  const back = key === "ArrowLeft" || key === "ArrowUp"
  return i >= 0 || !(forward || back)
    ? gridMove(i, [verses.length], NUMBER_COLS, key)
    : forward
      ? ahead
      : behind
}

export function onPickerKey(
  e: React.KeyboardEvent<HTMLInputElement>,
  p: Picker,
  moves: Moves,
  commit: Commit,
) {
  // Keys that commit or move an IME composition are the IME's, not the grid's.
  if (e.nativeEvent.isComposing || e.keyCode === 229) return
  if (e.key === "Enter") {
    e.preventDefault()
    onEnter(p, moves, commit, e.metaKey || e.ctrlKey)
    return
  }
  const { step, shown, pending, at, ot, nt, verses, moving, stepKey, setCursor } = p
  const isMove = e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End"
  if (!isMove) return
  // Home and End keep their text meaning while the field has words in it.
  if ((e.key === "Home" || e.key === "End") && step.kind === "books" && shown.trim()) return
  e.preventDefault()
  // The grid is a beat behind the field. Moving it now would undo the typing.
  if (pending) return
  if (step.kind === "books" || step.kind === "chapters") {
    const next =
      step.kind === "books"
        ? gridMove(at, [ot.length, nt.length], BOOK_COLS, e.key)
        : gridMove(at, [step.book.chapters], NUMBER_COLS, e.key)
    if (next == null) return
    setCursor({ key: stepKey, i: next })
    document.getElementById(`pick-${next}`)?.scrollIntoView({ block: "nearest" })
  } else if (verses.length > 0) {
    if (moving == null) return moves.pickVerse(verses[0]!.verse, false)
    const next = tileBeside(verses, moving, e.key)
    if (next != null) moves.pickVerse(verses[next]!.verse, e.shiftKey)
  }
}
