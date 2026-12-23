/** One row of the finder: a song, a verse, a way into the Bible, media or slides. */
import { memo } from "react"
import {
  BookOpenIcon,
  ChevronRightIcon,
  FilmIcon,
  ImageIcon,
  MusicIcon,
  PlusIcon,
  PresentationIcon,
  TextQuoteIcon,
} from "lucide-react"
import { unlessOnControl } from "@/lib/double-click"
import { cn } from "@/lib/utils"
import { songIn } from "@/search/actions"
import type { Row } from "@/search/rows"
import type { ScheduleItem } from "@/types"
import { canAdd, opens, type RowDoes } from "./finder-list"
import { songMeta, verseTitle } from "./finder-words"

function RowIcon({ row }: { row: Row }) {
  const Icon =
    row.kind === "song"
      ? MusicIcon
      : row.kind === "verse"
        ? TextQuoteIcon
        : row.kind === "media"
          ? row.item.kind === "video"
            ? FilmIcon
            : ImageIcon
          : row.kind === "deck"
            ? PresentationIcon
            : BookOpenIcon
  return <Icon aria-hidden className="size-5" />
}

/** A pill on the white picked row. It takes the dark selection colors. */
const onSel =
  "h-8 rounded-full border border-sel-text/25 px-3 text-compact font-semibold text-sel-text hover:bg-sel-text/8"

/** Up to 200 rows show, so an arrow key draws only the two it changes. */
export const FinderRow = memo(function FinderRow({
  row,
  on,
  translation,
  scheduled,
  does,
}: {
  row: Row
  on: boolean
  translation: string
  scheduled: ScheduleItem[]
  does: RowDoes
}) {
  let title: string
  let meta: string
  let again = false
  switch (row.kind) {
    case "song":
      again = songIn(scheduled, row.hit)
      title = row.hit.title
      meta = songMeta(row.hit, again)
      break
    case "verse":
      title = verseTitle(row.verse)
      meta = row.verse.text
      break
    case "reference":
      title = row.label
      meta =
        row.ref.startVerse == null
          ? `Bible · ${translation} · Pick the verses next`
          : `Bible · ${translation}`
      break
    case "picker":
      title = "Open the Bible"
      meta = "Pick a book, a chapter and verses"
      break
    case "media":
      title = row.item.name
      meta = row.item.kind === "video" ? "Video" : "Image"
      break
    case "deck":
      title = row.deck.title
      meta = `Slides · ${row.deck.slides.length} ${row.deck.slides.length === 1 ? "slide" : "slides"}`
      break
  }

  return (
    <div
      id={`finder-${row.key}`}
      role="option"
      aria-selected={on}
      title={row.kind === "song" ? (row.hit.firstLine ?? undefined) : undefined}
      // Keep focus in the field, so typing carries on.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => does.point(row)}
      onDoubleClick={unlessOnControl(() => does.send(row))}
      className={cn(
        "flex min-h-15 cursor-default items-center gap-3.5 rounded-2xl px-3 py-2",
        on ? "bg-sel text-sel-text ring-1 ring-sel-edge" : "hover:bg-control",
      )}
    >
      <span
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-xl",
          on ? "bg-sel-edge text-sel-text" : "bg-control text-text-2",
        )}
      >
        <RowIcon row={row} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{title}</span>
        <span className={cn("block truncate text-compact", on ? "text-sel-muted" : "text-text-2")}>
          {meta}
        </span>
      </span>
      {/* Mouse ways to Ctrl+Enter and Tab. Hidden, so the option reads as one name. */}
      {on && canAdd(row) && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={cn(onSel, "flex items-center gap-1.5")}
          onClick={() => does.add(row)}
        >
          <PlusIcon aria-hidden className="size-4" />
          {again ? "Add again" : "Add"}
        </button>
      )}
      {on && opens(row) && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={cn(onSel, "flex items-center gap-1 pr-2")}
          onClick={() => does.open(row)}
        >
          {row.kind === "song" ? "Verses" : "Open"}
          <ChevronRightIcon aria-hidden className="size-4" />
        </button>
      )}
    </div>
  )
})
