import { Suspense, useLayoutEffect, useRef } from "react"
import {
  ArrowUpRightIcon,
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
import { booksOf, retryBooks, retryChapter } from "@/search/data"
import { typedOn, type PickerStep } from "@/lib/bible-reference"
import { search, useSearch } from "@/search/store"
import { askForBible, useBibleStore } from "@/stores/bible-store"
import { focusTheField } from "./focus-field"
import { Choice, Hints } from "./parts"
import { Loader } from "@/components/ui/loader"

import { onPickerKey, pickerCommit, pickerMoves } from "./picker-actions"
import { BooksGrid, ChaptersGrid, VersesGrid } from "./picker-grids"
import { couldntRead, pickerStatus, usePicker, type Picker } from "./picker-state"

/** Book, chapter and verses, picked from grids or typed as a reference. */
export function BiblePicker() {
  const open = useSearch((s) => s.open === "picker")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && search.close()}>
      <DialogContent
        flush
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={focusTheField}
        onCloseAutoFocus={search.returnFocus}
        // Below the top bar, so it never cuts through the island.
        className="top-[max(7vh,5rem)] flex max-h-[min(86vh,calc(100dvh-6rem))] translate-y-0 flex-col sm:max-w-[1040px]"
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
      <DialogTitle>Bible</DialogTitle>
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

function PickerBody() {
  const p = usePicker()
  const { reference, step, pending } = p
  const field = useRef<HTMLInputElement>(null)
  const moves = pickerMoves(p)
  const commit = pickerCommit(p)
  const status = pickerStatus(p)
  const { stepKey } = p
  const { activeTile } = status

  // The marked tile stays in view however it was picked: typed, clicked,
  // stepped to, or there already when the picker opened. Before the paint, so
  // a long chapter doesn't show its top first and then jump.
  useLayoutEffect(() => {
    if (activeTile) document.getElementById(activeTile)?.scrollIntoView({ block: "nearest" })
  }, [stepKey, activeTile])

  // The button that goes back leaves with its step. The keys go on in the field.
  function toBooks() {
    if (pending || step.kind === "books") return
    field.current?.focus()
    moves.backToBooks(step.book)
  }
  function toChapters() {
    if (pending || step.kind !== "verses") return
    field.current?.focus()
    moves.backToChapters(step.book, step.chapter)
  }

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
            aria-expanded={status.listOpen}
            aria-controls={status.listOpen ? "picker-grid" : undefined}
            aria-activedescendant={activeTile}
            aria-autocomplete="list"
            value={reference}
            placeholder="Type a reference, like John 3:16"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const { value, selectionStart } = e.target
              // A change further back is an edit, not the next words.
              const atEnd = selectionStart === value.length
              search.setReference(atEnd ? typedOn(reference, value, p.books) : value)
              // Typed text sets both ends of the pick. Shift moves the last one again.
              p.setEnd({ key: "", n: 0 })
            }}
            onKeyDown={(e) => onPickerKey(e, p, moves, commit)}
            className="min-w-0 flex-1 bg-transparent font-display text-[30px] leading-tight font-semibold text-text outline-none placeholder:text-text-3"
          />
          <Steps at={step.kind} pending={pending} onBooks={toBooks} onChapters={toChapters} />
        </div>
        <p role="status" className="sr-only">
          {pending ? status.loadingChapter : status.empty}
        </p>
      </div>

      <div
        className={cn(
          "flex h-[min(520px,56vh)] flex-col overflow-y-auto px-6 py-4 transition-opacity",
          // Scroll the cursor clear of the step's title and the docked preview.
          step.kind !== "books" && "scroll-pt-16 scroll-pb-64",
          pending && "opacity-70 delay-150",
        )}
        inert={pending}
      >
        <PickerGrid
          p={p}
          moves={moves}
          pickName={status.pickName}
          onBooks={toBooks}
          onChapters={toChapters}
        />
      </div>

      <PickerFooter
        verses={step.kind === "verses"}
        pickName={status.pickName}
        ready={status.pickName != null && !pending}
        onAdd={() => void commit.add()}
        onSend={() => void commit.send()}
      />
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

/** The tiles of the step the picker is on. */
function PickerGrid({
  p,
  moves,
  pickName,
  onBooks,
  onChapters,
}: {
  p: Picker
  moves: ReturnType<typeof pickerMoves>
  pickName: string | null
  onBooks: () => void
  onChapters: () => void
}) {
  const { books, tiles, ot, nt, at, step, shown, verses, picked } = p
  const { translationId, abbreviation, booksFailed, versesFailed } = p
  return (
    <>
      {step.kind === "books" && (
        <BooksGrid
          ot={ot}
          nt={nt}
          at={at}
          empty={books.length === 0 ? "none" : tiles.length === 0 ? shown.trim() : null}
          failed={booksFailed ? couldntRead(abbreviation) : null}
          onRetry={() => retryBooks(translationId)}
          onOpen={moves.openBook}
        />
      )}
      {step.kind === "chapters" && (
        <ChaptersGrid
          book={step.book}
          at={at}
          translationId={translationId}
          abbreviation={abbreviation}
          onBack={onBooks}
          onOpen={(c) => moves.openChapter(step.book, c)}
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
          onBack={onChapters}
          onPick={moves.pickVerse}
        />
      )}
    </>
  )
}

function PickerFooter({
  verses,
  pickName,
  ready,
  onAdd,
  onSend,
}: {
  verses: boolean
  pickName: string | null
  ready: boolean
  onAdd: () => void
  onSend: () => void
}) {
  return (
    <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
      <Hints
        items={
          verses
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
      <Button variant="secondary" disabled={!ready} onClick={onAdd}>
        <PlusIcon />
        Add to schedule
      </Button>
      <Button disabled={!ready} onClick={onSend}>
        <ArrowUpRightIcon />
        {pickName ? `Send ${pickName} to Preview` : "Send to Preview"}
        <CornerDownLeftIcon aria-hidden className="size-4" />
      </Button>
    </div>
  )
}
