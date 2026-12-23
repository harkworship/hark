import { memo, Suspense, use, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  FilmIcon,
  ImageIcon,
  MusicIcon,
  PlusIcon,
  PresentationIcon,
  SearchIcon,
  TextQuoteIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { unlessOnControl } from "@/lib/double-click"
import { MOD } from "@/lib/keys"
import { pressed, useKeyLabel } from "@/lib/hotkeys-live"
import { cn } from "@/lib/utils"
import { addSong, sendSong, songIn } from "@/search/actions"
import { retryBooks, retrySong, songOf, useSongFailed } from "@/search/data"
import { bookLabel } from "@/lib/bible-reference"
import { countLabel, type Row } from "@/search/rows"
import { search, searchesByMeaning, useSearch, type Scope } from "@/search/store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { ScheduleItem, SongHit, Verse } from "@/types"
import {
  canAdd,
  rowActions,
  useFinderList,
  type Cursor,
  type FinderRows,
  type RowActions,
} from "./finder-list"
import { Choice, Hints, TryAgain } from "./parts"
import { Loader } from "@/components/ui/loader"

const SCOPES: { value: Scope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "songs", label: "Songs" },
  { value: "bible", label: "Bible" },
  { value: "media", label: "Media" },
  { value: "slides", label: "Slides" },
]

/** Spotlight for everything the operator can put on screen. ⌘K opens it on songs. */
export function Finder() {
  const open = useSearch((s) => s.open === "finder")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && search.close()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={search.returnFocus}
        // Pinned near the top, so the box doesn't jump as results come and go.
        // It starts below the top bar, so it never cuts through the island.
        className="top-[max(9vh,5rem)] flex max-h-[min(82vh,calc(100dvh-6rem))] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[920px]"
      >
        <DialogTitle className="sr-only">Find</DialogTitle>
        <Suspense fallback={<div className="h-40" />}>
          <FinderBody />
        </Suspense>
      </DialogContent>
    </Dialog>
  )
}

function FinderBody() {
  const [cursor, setCursor] = useState<Cursor>({ key: "", row: "", i: 0 })
  const [detail, setDetail] = useState<SongHit | null>(null)
  // A send started in one view must not land after the operator moved to the other.
  const show = (hit: SongHit | null) => {
    search.drop()
    setDetail(hit)
  }
  if (detail) {
    return (
      <Suspense fallback={<div className="h-80" />}>
        <SongVerses hit={detail} onBack={() => show(null)} />
      </Suspense>
    )
  }
  return <FinderList cursor={cursor} setCursor={setCursor} onVerses={show} />
}

function songMeta(hit: SongHit, inSchedule: boolean): string {
  return [
    hit.number != null && `No. ${hit.number}`,
    hit.collection,
    `${hit.sections} ${hit.sections === 1 ? "verse" : "verses"}`,
    inSchedule && "In schedule",
  ]
    .filter(Boolean)
    .join(" · ")
}

function verseTitle(v: Verse): string {
  return `${bookLabel(v.book_name)} ${v.chapter}:${v.verse}`
}

/** What Enter does to the row, said on the send button. */
function sendLabel(row: Row | undefined): string {
  switch (row?.kind) {
    case "song":
      return "Send song to Preview"
    case "verse":
      return `Send ${verseTitle(row.verse)} to Preview`
    case "reference":
      return row.ref.startVerse == null ? `Open ${row.label}` : `Send ${row.label} to Preview`
    case "media":
      return `Send ${row.item.kind} to Preview`
    case "deck":
      return "Send slides to Preview"
    case "picker":
      return "Open the Bible"
    default:
      return "Send to Preview"
  }
}

/** Rows that Tab opens: a song's verses, or a place in the Bible picker. */
function opens(row: Row | undefined): boolean {
  return row?.kind === "song" || row?.kind === "reference" || row?.kind === "verse"
}

function FinderList({
  cursor,
  setCursor,
  onVerses,
}: {
  cursor: Cursor
  setCursor: (c: Cursor) => void
  onVerses: (hit: SongHit) => void
}) {
  const list = useFinderList(cursor, setCursor)
  const { query, rows, loading, failed } = list
  const actions = rowActions(list, onVerses)
  const does = useRowDoes(list, actions)
  const nothing = query.trim() !== "" && rows.length === 0 && !loading && !failed

  return (
    <>
      <FinderField list={list} actions={actions} />
      {nothing && <NothingFound list={list} />}
      <div hidden={nothing} className="min-h-0 flex-1 overflow-y-auto p-2">
        <FinderNotices list={list} />
        <div id="finder-list" role="listbox" aria-label="Results" hidden={nothing}>
          {rows.map((r, i) => (
            <FinderRow
              key={r.key}
              row={r}
              on={i === list.at}
              translation={list.translation}
              scheduled={list.scheduled}
              does={does}
            />
          ))}
        </div>
      </div>

      <FinderFooter list={list} send={actions.send} />
    </>
  )
}

/** What the mouse does with a row. */
interface RowDoes {
  point: (r: Row) => void
  send: (r: Row) => void
  add: (r: Row) => void
  open: (r: Row) => void
}

/**
 * The same functions on every render, so a row draws again only when it
 * changes. They act on the list as it was last drawn.
 */
function useRowDoes(list: FinderRows, actions: RowActions): RowDoes {
  const drawn = useRef({ list, actions })
  useLayoutEffect(() => {
    drawn.current = { list, actions }
  })
  return useMemo(
    () => ({
      point: (r) => drawn.current.list.move(drawn.current.list.rows.indexOf(r)),
      send: (r) => void drawn.current.actions.send(r),
      add: (r) => void drawn.current.actions.add(r),
      open: (r) => drawn.current.actions.open(r),
    }),
    [],
  )
}

/** The text field, how many rows it found, and where to look. */
function FinderField({ list, actions }: { list: FinderRows; actions: RowActions }) {
  const { query, scope, rows, at, row, loading, failed, move } = list
  const { open, enter } = actions
  return (
    <div className="flex flex-col gap-4 border-b border-hairline px-6 pt-5 pb-4">
      <div className="flex items-center gap-3">
        <SearchIcon aria-hidden className="size-6 shrink-0 text-text-2" />
        <input
          autoFocus
          role="combobox"
          aria-label="Find a song, a verse, media or slides"
          aria-expanded
          aria-controls="finder-list"
          aria-activedescendant={row ? `finder-${row.key}` : undefined}
          aria-autocomplete="list"
          value={query}
          placeholder="Find a hymn, a verse, media or slides"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => search.setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              if (rows.length === 0) return
              const d = e.key === "ArrowDown" ? 1 : -1
              move(Math.min(Math.max(at + d, 0), rows.length - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              void enter(e.metaKey || e.ctrlKey)
            } else if (e.key === "Tab" && !e.shiftKey && opens(row)) {
              e.preventDefault()
              open(row!)
            } else if (pressed("findSong", e.nativeEvent)) {
              // The key that opened the finder on songs widens it to All,
              // and narrows it back to songs.
              e.preventDefault()
              search.setScope(scope === "songs" ? "all" : "songs")
            }
          }}
          className="min-w-0 flex-1 bg-transparent font-display text-[32px] leading-tight font-semibold text-text outline-none placeholder:text-text-3"
        />
        <span aria-live="polite" className="shrink-0 text-compact text-text-2">
          {query.trim() || scope !== "all" ? (
            loading ? (
              <span className="flex items-center gap-2">
                <Loader />
                Searching…
              </span>
            ) : failed ? (
              ""
            ) : (
              countLabel(scope, rows)
            )
          ) : (
            ""
          )}
        </span>
      </div>
      <Choice label="Look in" value={scope} options={SCOPES} onChange={search.setScope} keepFocus />
    </div>
  )
}

const scopeName = (scope: Scope) => SCOPES.find((s) => s.value === scope)!.label

// The empty state's buttons go away once pressed, so typing carries on in the field.
const focusField = () =>
  document.querySelector<HTMLElement>('[aria-controls="finder-list"]')?.focus()

function NothingFound({ list: { query, scope } }: { list: FinderRows }) {
  const q = query.trim()
  // Where to look next: a narrowed scope widens to All, and All, which matches
  // words only, hands a paraphrase to the Bible scope, which also looks by meaning.
  const wider: { scope: Scope; label: string } | undefined =
    scope !== "all"
      ? { scope: "all", label: "Look in All" }
      : searchesByMeaning(q)
        ? { scope: "bible", label: "Look in the Bible" }
        : undefined
  return (
    <EmptyState
      object="found"
      title={`Nothing found for “${q}”`}
      detail={
        scope !== "all"
          ? `This looked in ${scopeName(scope)} only. Check the spelling, or look in All.`
          : wider
            ? "All looks for these exact words. The Bible search also finds a verse by its meaning."
            : "Check the spelling or try another search."
      }
      className="min-h-0 overflow-y-auto"
    >
      {/* The search may still find it somewhere else, so looking there comes first. */}
      <div className="flex flex-wrap justify-center gap-2">
        {wider && (
          <Button
            onClick={() => {
              search.setScope(wider.scope)
              focusField()
            }}
          >
            {wider.label}
          </Button>
        )}
        <Button
          variant={wider ? "secondary" : "default"}
          onClick={() => {
            search.setQuery("")
            focusField()
          }}
        >
          Clear search
        </Button>
      </div>
    </EmptyState>
  )
}

/** What went wrong, and what to type while there is nothing to show. */
function FinderNotices({ list }: { list: FinderRows }) {
  const { query, scope, translation, namesIn, booksFailed, rows, loading, failed } = list
  const q = query.trim()
  return (
    <>
      {booksFailed && (
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 text-sm text-warning">
          <span>{`Hark couldn't read the book names for ${translation || "this Bible"}, so a typed reference won't be found. Try again.`}</span>
          <TryAgain onRetry={() => retryBooks(namesIn)} />
        </div>
      )}
      {failed && (
        <div className="flex items-center gap-3 px-4 pt-3 pb-2 text-sm text-warning">
          <span>Hark couldn&apos;t search. Try again.</span>
          <Button variant="secondary" disabled={loading} onClick={() => search.retry()}>
            {loading ? (
              <>
                <Loader />
                Trying…
              </>
            ) : (
              "Try again"
            )}
          </Button>
        </div>
      )}
      {!q && scope === "all" && (
        <p className="px-4 pt-3 pb-2 text-sm text-text-2">
          Type a hymn number or title, a reference like John 3:16, or words from a verse.
        </p>
      )}
      {rows.length === 0 && !loading && !q && (
        <p className="px-4 py-6 text-center text-sm text-text-2">
          {scope === "songs"
            ? "Type a hymn number, a title or a line."
            : `No ${scopeName(scope).toLowerCase()} yet.`}
        </p>
      )}
    </>
  )
}

function FinderFooter({
  list: { row, scope },
  send,
}: {
  list: FinderRows
  send: RowActions["send"]
}) {
  const findKey = useKeyLabel("findSong")
  return (
    <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
      <Hints
        items={[
          ["↑↓", "Move"],
          ...(row?.kind === "song" ? [["Tab", "Verses"] as [string, string]] : []),
          ...(row?.kind === "reference" || row?.kind === "verse"
            ? [["Tab", "Open in the Bible"] as [string, string]]
            : []),
          ...(row && canAdd(row) ? [[`${MOD}↵`, "Add"] as [string, string]] : []),
          [findKey, scope === "songs" ? "All" : "Songs"],
          ["Esc", "Close"],
        ]}
      />
      <span className="flex-1" />
      <Button variant="secondary" onClick={() => search.close()}>
        Cancel
      </Button>
      <Button disabled={!row} onClick={() => row && void send(row)}>
        <ArrowUpRightIcon />
        {sendLabel(row)}
        <CornerDownLeftIcon aria-hidden className="size-4" />
      </Button>
    </div>
  )
}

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
const FinderRow = memo(function FinderRow({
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

/** React only autofocuses form controls. Stable, so it runs once on mount. */
const focusOnMount = (el: HTMLElement | null) => el?.focus()

/** A song's verses, to send one or several together. */
function SongVerses({ hit, onBack }: { hit: SongHit; onBack: () => void }) {
  const song = use(songOf(hit.hymnalSlug, hit.id))
  const failed = useSongFailed(hit.hymnalSlug, hit.id)
  const scheduled = useScheduleStore((s) => s.items)
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [at, setAt] = useState(0)
  const sections = song?.sections ?? []
  const again = songIn(scheduled, hit)

  if (!song || sections.length === 0) {
    return (
      <div className="flex flex-col items-start gap-4 p-6">
        <Button variant="secondary" onClick={onBack} autoFocus>
          <ChevronLeftIcon />
          Songs
        </Button>
        {failed ? (
          <div className="flex items-center gap-3 text-sm text-warning">
            <span>{`Hark couldn't read ${hit.title}. Try again.`}</span>
            <TryAgain onRetry={() => retrySong(hit.hymnalSlug, hit.id)} />
          </div>
        ) : (
          <p className="text-sm text-text-2">This song has no verses to show.</p>
        )}
      </div>
    )
  }

  const toggle = (i: number) =>
    setTicked((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  const allTicked = ticked.size === sections.length
  const tickAll = () => setTicked(allTicked ? new Set() : new Set(sections.map((_, i) => i)))
  const picked = [...ticked].sort((a, b) => a - b)
  const send = async () => {
    if (picked.length === 0) return
    if (await sendSong(hit, picked, search.begin(), song)) search.close()
  }
  const add = () => void addSong(hit, again, search.begin())
  const moveTo = (i: number) => {
    setAt(i)
    document.getElementById(`song-part-${i}`)?.scrollIntoView({ block: "nearest" })
  }

  return (
    <>
      <div className="flex items-center gap-4 border-b border-hairline px-4 py-4">
        <Button variant="secondary" onClick={onBack}>
          <ChevronLeftIcon />
          Songs
        </Button>
        <h2 className="truncate font-display text-[28px] leading-tight font-semibold">
          {song.title}
        </h2>
        <span className="min-w-0 truncate text-compact text-text-2">{songMeta(hit, again)}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={add}>
          <PlusIcon />
          {again ? "Add again" : "Add to schedule"}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        <p className="px-3 pt-2 pb-1 text-compact text-text-2">
          <span className="font-semibold text-text">Verses</span> Tick more than one to send them
          together
        </p>
        <button
          type="button"
          role="checkbox"
          aria-checked={allTicked ? true : ticked.size > 0 ? "mixed" : false}
          onClick={tickAll}
          className="flex min-h-14 items-center gap-4 rounded-2xl px-3 text-left outline-none hover:bg-control focus-visible:shadow-focus"
        >
          <Tick state={allTicked ? "on" : ticked.size > 0 ? "some" : "off"} />
          <span>
            <span className="block text-[15px] font-semibold">Select all</span>
            <span className="block text-compact text-text-2">
              {ticked.size} of {sections.length} ticked
            </span>
          </span>
        </button>
        <div
          role="listbox"
          aria-label="Verses"
          aria-multiselectable
          aria-activedescendant={`song-part-${at}`}
          tabIndex={0}
          ref={focusOnMount}
          className="flex flex-col gap-1 outline-none"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            const last = sections.length - 1
            if (e.key === "ArrowDown") moveTo(Math.min(at + 1, last))
            else if (e.key === "ArrowUp") moveTo(Math.max(at - 1, 0))
            else if (e.key === "Home") moveTo(0)
            else if (e.key === "End") moveTo(last)
            else if (e.key === " ") toggle(at)
            else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) add()
            else if (e.key === "Enter") void send()
            else if (e.key === "Backspace" || e.key === "ArrowLeft") onBack()
            else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") tickAll()
            else return
            e.preventDefault()
          }}
        >
          {sections.map((s, i) => {
            const on = ticked.has(i)
            return (
              <div
                key={s.position}
                id={`song-part-${i}`}
                role="option"
                aria-selected={on}
                onClick={() => {
                  setAt(i)
                  toggle(i)
                }}
                className={cn(
                  "flex min-h-15 cursor-default items-center gap-4 rounded-2xl px-3 py-2",
                  i === at ? "bg-sel text-sel-text ring-1 ring-sel-edge" : "hover:bg-control",
                )}
              >
                <Tick state={on ? "on" : "off"} onSel={i === at} />
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold">{s.label}</span>
                  <span
                    className={cn(
                      "block truncate text-compact",
                      i === at ? "text-sel-muted" : "text-text-2",
                    )}
                  >
                    {s.text.split("\n")[0]}
                  </span>
                </span>
              </div>
            )
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-hairline px-6 py-3.5">
        <Hints
          items={[
            ["Space", "Tick"],
            ["↑↓", "Move"],
            [`${MOD}↵`, "Add song"],
            ["⌫", "Back"],
            ["Esc", "Close"],
          ]}
        />
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => search.close()}>
          Cancel
        </Button>
        <Button disabled={picked.length === 0} onClick={() => void send()}>
          <ArrowUpRightIcon />
          {picked.length === 0
            ? "Tick a verse to send"
            : picked.length === 1
              ? `Send ${sections[picked[0]!]!.label} to Preview`
              : `Send ${picked.length} verses to Preview`}
          <CornerDownLeftIcon aria-hidden className="size-4" />
        </Button>
      </div>
    </>
  )
}

/** A checkbox square. On the white cursor row it takes the dark selection colors. */
function Tick({ state, onSel = false }: { state: "on" | "off" | "some"; onSel?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[22px] shrink-0 place-items-center rounded border-2",
        state === "off"
          ? onSel
            ? "border-sel-text/50"
            : "border-text-2"
          : onSel
            ? "border-sel-text bg-sel-text text-sel"
            : "border-text bg-text text-ink",
      )}
    >
      {state === "on" && (
        <svg viewBox="0 0 12 12" className="size-3">
          <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}
      {state === "some" && <span className="h-0.5 w-2.5 rounded-full bg-current" />}
    </span>
  )
}
