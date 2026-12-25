import { Suspense, use, useDeferredValue } from "react"
import { ChevronLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { fadeEdges } from "@/lib/fade-edges"
import { cn } from "@/lib/utils"
import { chapterOf, retryChapter, useChapterFailed } from "@/search/data"
import { bookLabel, rangeLabel, type PickerStep } from "@/lib/bible-reference"
import type { Book, Verse } from "@/types"
import { Loader } from "@/components/ui/loader"

import { TryAgain } from "./parts"
import { couldntRead } from "./picker-state"

const tile =
  "grid cursor-default place-items-center rounded-sm text-[15px] font-semibold tabular-nums outline-none select-none"
/**
 * Keeps the preview in view under a long grid, such as Psalms. It lies over the
 * body's own bottom padding, which would otherwise count twice and need a scroll bar.
 */
const previewDock = "sticky -bottom-4 mt-4 -mb-4 bg-popup pb-4"
const tileOn = "bg-sel text-sel-text ring-1 ring-sel-edge"
const tileOff = "bg-control text-text hover:bg-control-hover"

/** A lookup failed, which is not the same as nothing being there. */
function Unread({ text, onRetry }: { text: string; onRetry: () => Promise<unknown> | void }) {
  return (
    <div className="m-auto flex flex-col items-center gap-3 text-sm text-text-2">
      <p aria-hidden>{text}</p>
      <TryAgain onRetry={onRetry} />
    </div>
  )
}

export function BooksGrid({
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

export function ChaptersGrid({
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

export function VersesGrid({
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
      {/* The words scroll anyway, so in a short window they give way to the verse
          numbers, down to about two lines. Then only one of the two scrolls. */}
      <div className={cn(previewDock, "flex min-h-43 flex-col short:min-h-37")}>
        {/* The words scroll inside the padding, so none sit on the rounded edge. */}
        <article
          aria-label="Verse preview"
          className="flex min-h-0 flex-col rounded-card bg-inset py-4"
        >
          <div
            // A new box when the first verse is picked or the last let go, so it starts at the top.
            key={picked.length > 0 ? "picked" : "taste"}
            ref={fadeEdges}
            className={cn(
              "max-h-48 fade-edges px-5",
              // Until a verse is picked, the words are a taste of the chapter. The
              // grid may scroll then, and two scroll bars side by side are one too many.
              picked.length > 0 ? "overflow-y-auto" : "overflow-hidden",
            )}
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
          </div>
        </article>
      </div>
    </>
  )
}
