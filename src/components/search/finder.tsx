import { Suspense, use, useDeferredValue, useMemo, useState } from "react"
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
import { island } from "@/engine/island"
import { MOD } from "@/lib/keys"
import { pressed, useKeyLabel } from "@/lib/hotkeys-live"
import { cn } from "@/lib/utils"
import {
  addDeck,
  addMedia,
  addSong,
  addVerses,
  sendDeck,
  sendMedia,
  sendSong,
  sendVerses,
  songIn,
} from "@/search/actions"
import {
  booksOf,
  chapterFailed,
  chapterOf,
  retryBooks,
  retryChapter,
  songOf,
  useBooksFailed,
} from "@/search/data"
import { bookLabel, referenceText, versesBetween } from "@/search/reference"
import { answerKey, buildRows, countLabel, type Row } from "@/search/rows"
import { search, searchesByMeaning, useSearch, type Scope } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { Book, ScheduleItem, SongHit, Verse } from "@/types"
import { Choice, Hints } from "./parts"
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

/**
 * Where the cursor is: on which row, for which text and scope. The row is
 * kept by key, so rows that land above it later don't move it. `i` places it
 * if that row goes.
 */
interface Cursor {
  key: string
  row: string
  i: number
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

/** Rows that Ctrl+Enter can add to the schedule. */
function canAdd(row: Row): boolean {
  return row.kind !== "picker" && !(row.kind === "reference" && row.ref.startVerse == null)
}

/** Whether Enter, or Ctrl+Enter when `adding`, does something with the row besides opening the Bible. */
function actsOn(row: Row, adding: boolean): boolean {
  return adding ? canAdd(row) : row.kind !== "picker"
}

/** No book names yet. Kept as one array, so the rows are not built again for nothing. */
const NO_BOOKS: Book[] = []

function FinderList({
  cursor,
  setCursor,
  onVerses,
}: {
  cursor: Cursor
  setCursor: (c: Cursor) => void
  onVerses: (hit: SongHit) => void
}) {
  const translationId = useBibleStore((s) => s.activeTranslationId)
  const translation = useBibleStore(
    (s) => s.translations.find((t) => t.id === s.activeTranslationId)?.abbreviation ?? "",
  )
  // The book names trail a Bible switch while the new ones load, so the field
  // stays shown and keeps focus. A typed reference is read only in the active
  // Bible's names, so it has no row until they are in.
  const namesIn = useDeferredValue(translationId)
  const shownBooks = use(booksOf(namesIn))
  const booksFailed = useBooksFailed(namesIn)
  const [tryingBooks, setTryingBooks] = useState(false)
  const named = namesIn === translationId
  const books = named ? shownBooks : NO_BOOKS
  const query = useSearch((s) => s.query)
  const scope = useSearch((s) => s.scope)
  const findKey = useKeyLabel("findSong")
  const songs = useSearch((s) => s.songs)
  const verses = useSearch((s) => s.verses)
  const answered = useSearch((s) => s.answered)
  const loading = useSearch((s) => s.loading)
  const failed = useSearch((s) => s.failed)
  const media = useMediaStore((s) => s.items)
  const decks = usePresentationStore((s) => s.items)
  const scheduled = useScheduleStore((s) => s.items)

  const rows = useMemo(
    () => buildRows({ query, scope, books, songs, verses, answered, translationId, media, decks }),
    [query, scope, books, songs, verses, answered, translationId, media, decks],
  )
  // The cursor belongs to one text, scope and Bible. New text or a Bible
  // switch starts it at the top.
  const listKey = `${scope}|${translationId}|${query}`
  // A typed reference always comes first, so what the lookups bring cannot
  // change the top row. The rows count as answered once it shows. While the
  // active Bible's book names load, a reference typed in them has no row yet.
  // A reference has a chapter number, so text without a digit is not one.
  const top = rows[0]
  const namesDue = !named && /\d/.test(query) && (scope === "all" || scope === "bible")
  const settled = answered === answerKey(scope, query, translationId) || top?.kind === "reference"
  // The row on top once the answer is in. Rows that land above it later, such
  // as fuzzy hits, leave the cursor on it. The Bible picker is only a way in,
  // so the first real hit takes its place. While the book names load, a
  // reference typed in them may still go on top, so there is no lead yet.
  const [lead, setLead] = useState({ key: "", row: "" })
  if (lead.key !== listKey && settled && !namesDue && top && top.kind !== "picker") {
    setLead({ key: listKey, row: top.key })
  }
  // Until the rows answer the text, Enter waits for the answer and sends its
  // top row, so mark no row and keep the send button waiting too. The same
  // holds while only the meaning search or the fuzzy match can bring a row
  // Enter acts on, and while the active Bible's book names load, since a
  // typed reference reads only in them. A row the operator moved to stays
  // marked, since Enter sends that one.
  const unanswered =
    cursor.key !== listKey &&
    (namesDue || (loading && (!settled || !rows.some((r) => actsOn(r, false)))))
  const at = unanswered ? -1 : placeCursor(rows, cursor, lead, listKey)
  const row = rows[at]

  function move(i: number) {
    setCursor({ key: listKey, row: rows[i]?.key ?? "", i })
    document.getElementById(`finder-${rows[i]?.key}`)?.scrollIntoView({ block: "nearest" })
  }

  /**
   * A typed reference needs its chapter fetched before it can go anywhere.
   * Returns nothing once `live` says the action went stale, and warns when
   * the reference is not in the Bible.
   */
  async function referenceVerses(
    r: Extract<Row, { kind: "reference" }>,
    live: () => boolean,
  ): Promise<Verse[]> {
    const { book, chapter, startVerse = 1, endVerse = startVerse } = r.ref
    let all = await chapterOf(translationId, book.book_number, chapter)
    // Enter on a chapter that failed to load asks again now.
    if (chapterFailed(translationId, book.book_number, chapter)) {
      all = await retryChapter(translationId, book.book_number, chapter)
    }
    if (!live()) return []
    if (chapterFailed(translationId, book.book_number, chapter)) {
      island.notify({
        tone: "warn",
        title: `Hark couldn't read ${translation || "this Bible"}. Try again.`,
      })
      return []
    }
    const picked = versesBetween(all, startVerse, endVerse)
    if (picked.length === 0) {
      island.notify({ tone: "warn", title: `${r.label} isn't in ${translation || "this Bible"}` })
    }
    return picked
  }

  function open(r: Row) {
    if (r.kind === "song") onVerses(r.hit)
    else if (r.kind === "reference") {
      const { book, chapter, startVerse, endVerse } = r.ref
      search.openPicker(referenceText(book, chapter, startVerse, endVerse))
    } else if (r.kind === "verse") {
      // By number, so the picker writes it in the active Bible's book names.
      const { book_number, chapter, verse } = r.verse
      search.openPicker({ book_number, chapter, verse })
    } else if (r.kind === "picker") search.openPicker()
  }

  /**
   * Send the row to Preview and close. A song or a typed reference loads
   * first, and goes only if `live` still holds once it has loaded.
   */
  async function send(r: Row, live = search.begin()) {
    switch (r.kind) {
      case "song":
        if (!(await sendSong(r.hit, undefined, live))) return
        break
      case "verse":
        sendVerses([r.verse])
        break
      case "reference": {
        if (r.ref.startVerse == null) return open(r)
        const got = await referenceVerses(r, live)
        if (got.length === 0) return
        sendVerses(got)
        break
      }
      case "media":
        sendMedia(r.item)
        break
      case "deck":
        sendDeck(r.deck)
        break
      case "picker":
        return open(r)
    }
    search.close()
  }

  async function add(r: Row, live = search.begin()) {
    if (r.kind === "song") await addSong(r.hit, songIn(scheduled, r.hit), live)
    else if (r.kind === "verse") addVerses([r.verse])
    else if (r.kind === "reference" && r.ref.startVerse != null)
      addVerses(await referenceVerses(r, live))
    else if (r.kind === "media") addMedia(r.item)
    else if (r.kind === "deck") addDeck(r.deck)
  }

  /**
   * Enter acts on the row the operator sees. A marked row acts at once, and
   * lookups still on their way only add rows. Text typed faster than the
   * lookup has no answer on screen yet and no row marked, so Enter waits for
   * the first answer and takes its top row, or the row the operator moved to.
   * While the active Bible's book names load, Enter waits for them, so a
   * reference typed in those names is read. A reference that reads in them
   * goes at once, since it is the top row whatever the lookups bring. Enter
   * does not wait for the meaning search or the fuzzy match unless the first
   * answer has no row this key can act on: then they are the only way to the
   * verse, so Enter waits for them and takes the top row. Typing on, closing,
   * a Bible switch or a newer action drops it.
   */
  async function enter(adding: boolean) {
    const live = search.begin()
    const act = (r: Row) => (adding ? add(r, live) : send(r, live))
    if (!namesDue && (!loading || row)) return row && act(row)
    const pointed = cursor.key === listKey ? row?.key : lead.key === listKey ? lead.row : undefined
    const names = namesDue ? await booksOf(translationId) : books
    const now = (): Row[] | null => {
      const s = search.get()
      const same =
        answerKey(s.scope, s.query, translationId) === answerKey(scope, query, translationId)
      if (!live() || s.open !== "finder" || !same) return null
      return buildRows({
        query: s.query,
        scope,
        books: names,
        songs: s.songs,
        verses: s.verses,
        answered: s.answered,
        translationId,
        media: useMediaStore.getState().items,
        decks: usePresentationStore.getState().items,
      })
    }
    let fresh = now()
    if (!fresh) return
    const ahead = fresh.find((f) => f.key === pointed) ?? fresh.find((f) => f.kind === "reference")
    if (ahead) return act(ahead)
    await search.answered()
    fresh = now()
    if (!fresh) return
    const mine = fresh.find((f) => f.key === pointed)
    if (mine) return act(mine)
    if (!fresh.some((f) => actsOn(f, adding)) && search.get().loading) {
      await search.settle()
      fresh = now()
      if (!fresh) return
    }
    if (fresh[0]) act(fresh[0])
  }

  const q = query.trim()
  const scopeName = SCOPES.find((s) => s.value === scope)!.label
  const nothing = q !== "" && rows.length === 0 && !loading && !failed
  // Where to look next: a narrowed scope widens to All, and All, which matches
  // words only, hands a paraphrase to the Bible scope, which also looks by meaning.
  const wider: { scope: Scope; label: string } | undefined =
    scope !== "all"
      ? { scope: "all", label: "Look in All" }
      : searchesByMeaning(q)
        ? { scope: "bible", label: "Look in the Bible" }
        : undefined
  // The empty state's buttons go away once pressed, so typing carries on in the field.
  const focusField = () =>
    document.querySelector<HTMLElement>('[aria-controls="finder-list"]')?.focus()

  return (
    <>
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
            {q || scope !== "all" ? (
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
        <Choice
          label="Look in"
          value={scope}
          options={SCOPES}
          onChange={search.setScope}
          keepFocus
        />
      </div>

      {nothing && (
        <EmptyState
          object="found"
          title={`Nothing found for “${q}”`}
          detail={
            scope !== "all"
              ? `This looked in ${scopeName} only. Check the spelling, or look in All.`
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
      )}
      <div hidden={nothing} className="min-h-0 flex-1 overflow-y-auto p-2">
        {booksFailed && (
          <div className="flex items-center gap-3 px-4 pt-3 pb-2 text-sm text-warning">
            <span>{`Hark couldn't read the book names for ${translation || "this Bible"}, so a typed reference won't be found. Try again.`}</span>
            <Button
              variant="secondary"
              disabled={tryingBooks}
              onClick={() => {
                setTryingBooks(true)
                void retryBooks(namesIn).finally(() => setTryingBooks(false))
              }}
            >
              {tryingBooks ? (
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
              : `No ${scopeName.toLowerCase()} yet.`}
          </p>
        )}
        <div id="finder-list" role="listbox" aria-label="Results" hidden={nothing}>
          {rows.map((r, i) => (
            <FinderRow
              key={r.key}
              row={r}
              on={i === at}
              translation={translation}
              scheduled={scheduled}
              onPoint={() => move(i)}
              onSend={() => void send(r)}
              onAdd={() => void add(r)}
              onOpen={() => open(r)}
            />
          ))}
        </div>
      </div>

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
    </>
  )
}

/**
 * The cursor row's place in `rows`, or -1 when there are none. Before the
 * operator moves, it is the lead row, the one on top when the answer came.
 */
function placeCursor(
  rows: Row[],
  cursor: Cursor,
  lead: { key: string; row: string },
  listKey: string,
): number {
  if (rows.length === 0) return -1
  if (cursor.key !== listKey) {
    const i = lead.key === listKey ? rows.findIndex((r) => r.key === lead.row) : -1
    return Math.max(i, 0)
  }
  const i = rows.findIndex((r) => r.key === cursor.row)
  return i >= 0 ? i : Math.min(cursor.i, rows.length - 1)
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

function FinderRow({
  row,
  on,
  translation,
  scheduled,
  onPoint,
  onSend,
  onAdd,
  onOpen,
}: {
  row: Row
  on: boolean
  translation: string
  scheduled: ScheduleItem[]
  onPoint: () => void
  onSend: () => void
  onAdd: () => void
  onOpen: () => void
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
      onClick={onPoint}
      onDoubleClick={onSend}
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
          onClick={onAdd}
          onDoubleClick={(e) => e.stopPropagation()}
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
          onClick={onOpen}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {row.kind === "song" ? "Verses" : "Open"}
          <ChevronRightIcon aria-hidden className="size-4" />
        </button>
      )}
    </div>
  )
}

/** React only autofocuses form controls. Stable, so it runs once on mount. */
const focusOnMount = (el: HTMLElement | null) => el?.focus()

/** A song's verses, to send one or several together. */
function SongVerses({ hit, onBack }: { hit: SongHit; onBack: () => void }) {
  const song = use(songOf(hit.hymnalSlug, hit.id))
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
        <p className="text-sm text-text-2">This song has no verses to show.</p>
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
