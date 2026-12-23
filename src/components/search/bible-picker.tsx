import { Suspense, use, useDeferredValue, useRef, useState } from "react"
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { island } from "@/engine/island"
import { MOD } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { addVerses, sendVerses } from "@/search/actions"
import {
  booksOf,
  chapterFailed,
  chapterOf,
  retryBooks,
  retryChapter,
  useBooksFailed,
  useChapterFailed,
} from "@/search/data"
import {
  bookLabel,
  gridMove,
  pickLabel,
  pickerStep,
  rangeLabel,
  referenceText,
  versesBetween,
  type PickerStep,
} from "@/search/reference"
import { search, useSearch } from "@/search/store"
import { askForBible, useBibleStore } from "@/stores/bible-store"
import type { Book, Verse } from "@/types"
import { Choice, Hints } from "./parts"
import { Loader } from "@/components/ui/loader"

const BOOK_COLS = 7
const NUMBER_COLS = 15

/** Book, chapter and verses, picked from grids or typed as a reference. */
export function BiblePicker() {
  const open = useSearch((s) => s.open === "picker")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && search.close()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={search.returnFocus}
        // Below the top bar, so it never cuts through the island.
        className="top-[max(7vh,5rem)] flex max-h-[min(86vh,calc(100dvh-6rem))] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[1040px]"
      >
        {/* The title stays up while the books load, so the dialog is always named. */}
        <PickerHead />
        <Suspense
          fallback={
            <div className="grid h-[580px] place-items-center text-text-2">
              <Loader size={24} label="Opening the Bible" />
            </div>
          }
        >
          <PickerBody />
        </Suspense>
      </DialogContent>
    </Dialog>
  )
}

function PickerHead() {
  const translations = useBibleStore((s) => s.translations)
  const live = useBibleStore((s) => s.activeTranslationId)
  const choices = translations
    .filter((t) => t.is_downloaded || t.id === live)
    .map((t) => ({ value: t.id, label: t.abbreviation }))
  return (
    <div className="flex items-center gap-4 border-b border-hairline px-5 py-3">
      <DialogTitle className="font-display text-[22px] leading-tight font-semibold">
        Bible
      </DialogTitle>
      {choices.length > 0 && (
        <Choice
          label="Translation"
          value={live}
          options={choices}
          onChange={(id) => void chooseTranslation(id)}
          keepFocus
        />
      )}
    </div>
  )
}

/**
 * Switch the Bible. Rust numbers each switch as it arrives, a spoken one as
 * it is heard, so the switch is asked for at once, not after an earlier one
 * finishes. The newest switch then wins whichever one finishes last. The
 * search store keeps the place, writing the field again in the new book
 * names, as it does for a switch from anywhere.
 */
async function chooseTranslation(id: number) {
  const was = useBibleStore.getState().activeTranslationId
  try {
    // Rust answers with the Bible in force, which a newer switch may have set.
    const won = await askForBible(id)
    // The books load first, so the new Bible and its names show together.
    await Promise.all([booksOf(was), booksOf(won.translation_id)])
    // A newer switch that is shown already, from here or a voice command, stays.
    useBibleStore.getState().followTranslation(won)
  } catch (err) {
    console.error(err)
    island.notify({ tone: "error", title: "Couldn't switch the Bible", detail: String(err) })
  }
}

/** Where verse n sits among the tiles, or -1. A translation can leave verses out. */
function tileOf(verses: Verse[], n: number): number {
  return verses.findIndex((v) => v.verse === n)
}

/** Which grid a step shows. The grid cursor belongs to one. */
function stepKeyOf(step: PickerStep, text: string): string {
  return step.kind === "books"
    ? `b|${text.trim().toLowerCase()}`
    : step.kind === "chapters"
      ? `c|${step.book.book_number}`
      : `v|${step.book.book_number}:${step.chapter}`
}

/** The book tiles in grid order, Old Testament first. */
function bookTiles(books: Book[]): Book[] {
  return [
    ...books.filter((b) => b.testament === "OT"),
    ...books.filter((b) => b.testament === "NT"),
  ]
}

/** The verses a step has picked. A range that runs past the chapter picks none. */
function pickedIn(step: PickerStep, verses: Verse[]): Verse[] {
  if (step.kind !== "verses" || step.from == null) return []
  return versesBetween(verses, step.from, step.to ?? step.from)
}

function PickerBody() {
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

  const field = useRef<HTMLInputElement>(null)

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
  // The button that goes back leaves with its step. The keys go on in the field.
  function backToBooks(book: Book) {
    if (pending) return
    field.current?.focus()
    const i = books.findIndex((b) => b.book_number === book.book_number)
    goTo("", { key: "b|", i: Math.max(i, 0) })
  }
  function backToChapters(book: Book, chapter: number) {
    if (pending) return
    field.current?.focus()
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

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    // Keys that commit or move an IME composition are the IME's, not the grid's.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const live = pickerStep(reference, books)
    if (e.key === "Enter") {
      e.preventDefault()
      const hasPick = live.kind === "verses" && live.from != null
      const adding = e.metaKey || e.ctrlKey
      // The add key only adds. With no verse picked it does nothing.
      if (hasPick) void (adding ? add() : send())
      else if (translationId !== liveTranslation) void enterOnceNamed(adding)
      else if (adding || pending) {
        return
      } else if (step.kind === "books" && tiles[at]) openBook(tiles[at])
      else if (step.kind === "chapters" && at < step.book.chapters) openChapter(step.book, at + 1)
      return
    }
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
      if (moving == null) return pickVerse(verses[0]!.verse, false)
      const i = tileOf(verses, moving)
      // A verse the chapter lacks sits in a gap. An arrow lands on the tile beside it.
      const after = verses.findIndex((v) => v.verse > moving)
      const ahead = after < 0 ? verses.length - 1 : after
      const behind = Math.max((after < 0 ? verses.length : after) - 1, 0)
      const forward = e.key === "ArrowRight" || e.key === "ArrowDown"
      const back = e.key === "ArrowLeft" || e.key === "ArrowUp"
      const next =
        i >= 0 || !(forward || back)
          ? gridMove(i, [verses.length], NUMBER_COLS, e.key)
          : forward
            ? ahead
            : behind
      if (next != null) pickVerse(verses[next]!.verse, e.shiftKey)
    }
  }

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

  return (
    <>
      <div className="border-b border-hairline px-5 py-3.5">
        <div className="flex items-center gap-3">
          <SearchIcon aria-hidden className="size-5 shrink-0 text-text-2" />
          <input
            ref={field}
            autoFocus
            role="combobox"
            aria-label="Reference"
            aria-expanded={listOpen}
            aria-controls={listOpen ? "picker-grid" : undefined}
            aria-activedescendant={gridUp ? activeTile : undefined}
            aria-autocomplete="list"
            value={reference}
            placeholder="Type a reference, like John 3:16"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              search.setReference(e.target.value)
              // Typed text sets both ends of the pick. Shift moves the last one again.
              setEnd({ key: "", n: 0 })
            }}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 bg-transparent font-display text-[30px] leading-tight font-semibold text-text outline-none placeholder:text-text-3"
          />
          <Steps
            at={step.kind}
            pending={pending}
            onBooks={() => step.kind !== "books" && backToBooks(step.book)}
            onChapters={() => step.kind === "verses" && backToChapters(step.book, step.chapter)}
          />
        </div>
        <p role="status" className="sr-only">
          {pending ? loadingChapter : empty}
        </p>
      </div>

      <div
        className={cn(
          "flex h-[min(520px,56vh)] flex-col overflow-y-auto px-6 py-4 transition-opacity",
          // Scroll the cursor clear of the docked preview.
          step.kind !== "books" && "scroll-pb-64",
          pending && "opacity-70 delay-150",
        )}
        inert={pending}
      >
        {step.kind === "books" && (
          <BooksGrid
            ot={ot}
            nt={nt}
            at={at}
            empty={books.length === 0 ? "none" : tiles.length === 0 ? shown.trim() : null}
            failed={booksFailed ? couldntRead(abbreviation) : null}
            onRetry={() => retryBooks(translationId)}
            onOpen={openBook}
          />
        )}
        {step.kind === "chapters" && (
          <ChaptersGrid
            book={step.book}
            at={at}
            translationId={translationId}
            abbreviation={abbreviation}
            onBack={() => backToBooks(step.book)}
            onOpen={(c) => openChapter(step.book, c)}
          />
        )}
        {step.kind === "verses" && (
          <VersesGrid
            step={step}
            verses={verses}
            picked={picked}
            pickName={pickName}
            abbreviation={abbreviation}
            failed={versesFailed ? couldntRead(abbreviation) : null}
            onRetry={() => retryChapter(translationId, step.book.book_number, step.chapter)}
            onBack={() => backToChapters(step.book, step.chapter)}
            onPick={pickVerse}
          />
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
        <Hints
          items={
            step.kind === "verses"
              ? [
                  ["←→↑↓", "Move"],
                  ["⇧", "Extend"],
                  [`${MOD}↵`, "Add"],
                  ["Esc", "Close"],
                ]
              : [
                  ["←→↑↓", "Move"],
                  ["↵", "Open"],
                  ["Esc", "Close"],
                ]
          }
        />
        <span className="flex-1" />
        {!pickName && <span className="text-compact text-text-2">Pick a verse to send</span>}
        <Button variant="secondary" onClick={() => search.close()}>
          Cancel
        </Button>
        <Button variant="secondary" disabled={!pickName || pending} onClick={() => void add()}>
          <PlusIcon />
          Add to schedule
        </Button>
        <Button disabled={!pickName || pending} onClick={() => void send()}>
          <ArrowUpRightIcon />
          {pickName ? `Send ${pickName} to Preview` : "Send to Preview"}
          <CornerDownLeftIcon aria-hidden className="size-4" />
        </Button>
      </div>
    </>
  )
}

const STEPS = [
  { kind: "books", name: "Book" },
  { kind: "chapters", name: "Chapter" },
  { kind: "verses", name: "Verse" },
] as const

/** Book, chapter, verse, with the step the picker is on marked. A step already passed goes back to it. */
function Steps({
  at,
  pending,
  onBooks,
  onChapters,
}: {
  at: PickerStep["kind"]
  pending: boolean
  onBooks: () => void
  onChapters: () => void
}) {
  const current = STEPS.findIndex((s) => s.kind === at)
  return (
    <ol aria-label="Step" className="flex shrink-0 items-center gap-1 text-compact text-text-3">
      {STEPS.map(({ kind, name }, i) => (
        <li key={kind} className="flex items-center gap-1">
          {i > 0 && <ChevronRightIcon aria-hidden className="size-3.5" />}
          {i < current ? (
            <button
              type="button"
              title={`Back to the ${kind}`}
              aria-disabled={pending}
              onMouseDown={(e) => e.preventDefault()}
              onClick={kind === "books" ? onBooks : onChapters}
              className="-mx-1.5 h-9 cursor-pointer rounded-sm px-1.5 text-text-2 underline-offset-4 transition-opacity outline-none hover:text-text hover:underline focus-visible:shadow-focus aria-disabled:cursor-default aria-disabled:opacity-70 aria-disabled:delay-150"
            >
              {name}
            </button>
          ) : (
            <span
              aria-current={i === current ? "step" : undefined}
              className={cn(i === current && "font-semibold text-text")}
            >
              {name}
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

const tile =
  "grid cursor-default place-items-center rounded-sm text-[15px] font-semibold tabular-nums outline-none select-none"
/** Keeps the preview in view under a long grid, such as Psalms. */
const previewDock = "sticky -bottom-4 mt-4 bg-popup pb-4"
const tileOn = "bg-sel text-sel-text ring-1 ring-sel-edge"
const tileOff = "bg-control text-text hover:bg-control-hover"

const couldntRead = (abbreviation: string) =>
  `Hark couldn't read ${abbreviation || "this Bible"}. Try again.`

/** A lookup failed, which is not the same as nothing being there. */
function Unread({ text, onRetry }: { text: string; onRetry: () => Promise<unknown> | void }) {
  const [trying, setTrying] = useState(false)
  return (
    <div className="m-auto flex flex-col items-center gap-3 text-sm text-text-2">
      <p aria-hidden>{text}</p>
      <Button
        variant="secondary"
        disabled={trying}
        onClick={() => {
          setTrying(true)
          void Promise.resolve(onRetry()).finally(() => setTrying(false))
        }}
      >
        {trying ? (
          <>
            <Loader />
            Trying…
          </>
        ) : (
          "Try again"
        )}
      </Button>
    </div>
  )
}

function BooksGrid({
  ot,
  nt,
  at,
  empty,
  failed,
  onRetry,
  onOpen,
}: {
  ot: Book[]
  nt: Book[]
  at: number
  empty: string | null
  failed: string | null
  onRetry: () => Promise<unknown>
  onOpen: (book: Book) => void
}) {
  if (empty === "none" && failed) return <Unread text={failed} onRetry={onRetry} />
  if (empty === "none") {
    return (
      <p aria-hidden className="m-auto text-sm text-text-2">
        No Bible is installed yet. Add one in Settings.
      </p>
    )
  }
  if (empty != null) {
    return (
      <p aria-hidden className="m-auto text-sm text-text-2">
        No book starts with “{empty}”. Type a book, like John, or a reference, like John 3:16.
      </p>
    )
  }
  const section = (title: string, list: Book[], offset: number) =>
    list.length > 0 && (
      <div role="group" aria-label={title}>
        <p aria-hidden className="pt-1 pb-2 text-compact font-semibold text-text-2">
          {title}
        </p>
        <div className="grid grid-cols-7 gap-1.5">
          {list.map((b, k) => {
            const i = offset + k
            return (
              <div
                key={b.book_number}
                id={`pick-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onOpen(b)}
                className={cn(tile, "h-10 truncate px-2 font-normal", i === at ? tileOn : tileOff)}
              >
                {bookLabel(b.name)}
              </div>
            )
          })}
        </div>
      </div>
    )
  return (
    <div id="picker-grid" role="listbox" aria-label="Books" className="flex flex-col gap-4">
      {section("Old Testament", ot, 0)}
      {section("New Testament", nt, ot.length)}
    </div>
  )
}

function StepHead({
  back,
  onBack,
  title,
  meta,
  children,
}: {
  back: string
  onBack: () => void
  title: string
  meta: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-3 pb-3">
      <Button
        variant="secondary"
        size="sm"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onBack}
      >
        <ChevronLeftIcon />
        {back}
      </Button>
      <h3 className="font-display text-[24px] leading-tight font-semibold">{title}</h3>
      <span className="text-compact text-text-2">{meta}</span>
      {children}
    </div>
  )
}

function ChaptersGrid({
  book,
  at,
  translationId,
  abbreviation,
  onBack,
  onOpen,
}: {
  book: Book
  at: number
  translationId: number
  abbreviation: string
  onBack: () => void
  onOpen: (chapter: number) => void
}) {
  return (
    <>
      <StepHead
        back="Books"
        onBack={onBack}
        title={bookLabel(book.name)}
        meta={`${book.chapters} ${book.chapters === 1 ? "chapter" : "chapters"}`}
      />
      <div
        id="picker-grid"
        role="listbox"
        aria-label="Chapters"
        className="grid grid-cols-15 gap-1.5"
      >
        {Array.from({ length: book.chapters }, (_, i) => (
          <div
            key={i}
            id={`pick-${i}`}
            role="option"
            aria-selected={i === at}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onOpen(i + 1)}
            className={cn(tile, "h-12", i === at ? tileOn : tileOff)}
          >
            {i + 1}
          </div>
        ))}
      </div>
      <div className={previewDock}>
        <Suspense
          fallback={
            <div className="grid h-32 place-items-center rounded-card bg-inset text-text-2">
              <Loader size={24} />
            </div>
          }
        >
          <ChapterPreview
            book={book}
            chapter={at + 1}
            translationId={translationId}
            abbreviation={abbreviation}
          />
        </Suspense>
      </div>
    </>
  )
}

/** The chapter under the cursor, so the operator can check it before opening. */
function ChapterPreview({
  book,
  chapter: wanted,
  translationId,
  abbreviation,
}: {
  book: Book
  chapter: number
  translationId: number
  abbreviation: string
}) {
  // Arrowing along the row keeps the last chapter up until the next one loads.
  const chapter = useDeferredValue(wanted)
  const verses = use(chapterOf(translationId, book.book_number, chapter))
  const failed = useChapterFailed(translationId, book.book_number, chapter)
  if (failed) {
    return (
      <Unread
        text={couldntRead(abbreviation)}
        onRetry={() => retryChapter(translationId, book.book_number, chapter)}
      />
    )
  }
  return (
    <article aria-label="Chapter preview" className="rounded-card bg-inset px-5 py-4">
      <p className="pb-2 text-compact text-text-2">
        <span className="font-display text-[22px] font-semibold text-text">
          {bookLabel(book.name)} {chapter}
        </span>{" "}
        {abbreviation} · {verses.length} verses
      </p>
      <div className="flex flex-col gap-1 text-[15px] leading-relaxed text-text-2">
        {verses.slice(0, 4).map((v) => (
          <p key={v.verse} className="truncate">
            <span className="pr-1.5 tabular-nums">{v.verse}</span>
            {v.text}
          </p>
        ))}
      </div>
    </article>
  )
}

function VersesGrid({
  step,
  verses,
  picked,
  pickName,
  abbreviation,
  failed,
  onRetry,
  onBack,
  onPick,
}: {
  step: Extract<PickerStep, { kind: "verses" }>
  verses: Verse[]
  picked: Verse[]
  pickName: string | null
  abbreviation: string
  failed: string | null
  onRetry: () => Promise<unknown>
  onBack: () => void
  onPick: (n: number, extend: boolean) => void
}) {
  const name = `${bookLabel(step.book.name)} ${step.chapter}`
  if (verses.length === 0) {
    return (
      <>
        <StepHead back="Chapters" onBack={onBack} title={name} meta="" />
        {failed && <Unread text={failed} onRetry={onRetry} />}
        {!failed && (
          <p aria-hidden className="m-auto text-sm text-text-2">
            {bookLabel(step.book.name)} has {step.book.chapters}{" "}
            {step.book.chapters === 1 ? "chapter" : "chapters"} in {abbreviation || "this Bible"}.
          </p>
        )}
      </>
    )
  }
  const lo = picked[0]?.verse
  const hi = picked.at(-1)?.verse
  const inPick = (n: number) => lo != null && hi != null && n >= lo && n <= hi
  const next = hi != null ? verses.find((v) => v.verse === hi + 1) : undefined
  const shown = picked.length > 0 ? picked : verses.slice(0, 3)

  return (
    <>
      <StepHead back="Chapters" onBack={onBack} title={name} meta={`${verses.length} verses`}>
        {lo != null && hi != null && (
          <span className="rounded-full bg-sel px-3 py-1 text-compact font-semibold text-sel-text">
            {rangeLabel(lo, hi)}
          </span>
        )}
      </StepHead>
      <div
        id="picker-grid"
        role="listbox"
        aria-label="Verses"
        aria-multiselectable
        className="grid grid-cols-15 gap-1.5"
      >
        {verses.map((v, i) => (
          <div
            key={v.verse}
            id={`pick-${i}`}
            role="option"
            aria-selected={inPick(v.verse)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => onPick(v.verse, e.shiftKey)}
            className={cn(tile, "h-12", inPick(v.verse) ? tileOn : tileOff)}
          >
            {v.verse}
          </div>
        ))}
      </div>
      <div className={previewDock}>
        <article
          aria-label="Verse preview"
          className="max-h-56 overflow-y-auto rounded-card bg-inset px-5 py-4"
        >
          <p className="pb-2 text-compact text-text-2">
            <span className="font-display text-[22px] font-semibold text-text">
              {pickName ?? name}
            </span>{" "}
            {abbreviation}
          </p>
          <div
            className={cn(
              "flex flex-col gap-2 text-[16px] leading-relaxed",
              picked.length > 0 ? "text-text" : "text-text-2",
            )}
          >
            {shown.map((v) => (
              <p key={v.verse}>
                <span className="pr-1.5 tabular-nums">{v.verse}</span>
                {v.text}
              </p>
            ))}
            {next && (
              <p className="text-text-3">
                <span className="pr-1.5 tabular-nums">{next.verse}</span>
                {next.text}
              </p>
            )}
          </div>
        </article>
      </div>
    </>
  )
}
