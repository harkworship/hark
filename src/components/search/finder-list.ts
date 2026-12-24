/**
 * The finder's rows, which one the cursor is on, and what Enter, Tab and
 * Ctrl+Enter do with it. finder.tsx draws it.
 */
import { use, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react"
import { island } from "@/engine/island"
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
import { booksOf, chapterFailed, chapterOf, retryChapter, useBooksFailed } from "@/search/data"
import { referenceText, versesBetween } from "@/lib/bible-reference"
import { afterPresses } from "@/lib/double-click"
import { answerKey, buildRows, type Row } from "@/search/rows"
import { search, useSearch } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { Book, SongHit, Verse } from "@/types"

/**
 * Where the cursor is: on which row, for which text and scope. The row is
 * kept by key, so rows that land above it later don't move it. `i` places it
 * if that row goes.
 */
export interface Cursor {
  key: string
  row: string
  i: number
}

/** Rows that Ctrl+Enter can add to the schedule. */
export function canAdd(row: Row): boolean {
  return row.kind !== "picker" && !(row.kind === "reference" && row.ref.startVerse == null)
}

/** Rows that Tab opens: a song's verses, or a place in the Bible picker. */
export function opens(row: Row | undefined): boolean {
  return row?.kind === "song" || row?.kind === "reference" || row?.kind === "verse"
}

/** Whether Enter, or Ctrl+Enter when `adding`, does something with the row besides opening the Bible. */
function actsOn(row: Row, adding: boolean): boolean {
  return adding ? canAdd(row) : row.kind !== "picker"
}

/** No book names yet. Kept as one array, so the rows are not built again for nothing. */
const NO_BOOKS: Book[] = []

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

/** The rows for what is typed, and the one the cursor is on. */
export function useFinderList(cursor: Cursor, setCursor: (c: Cursor) => void) {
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
  const named = namesIn === translationId
  const books = named ? shownBooks : NO_BOOKS
  const query = useSearch((s) => s.query)
  const scope = useSearch((s) => s.scope)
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

  const mark = (i: number) => setCursor({ key: listKey, row: rows[i]?.key ?? "", i })
  const rowAt = (i: number) => document.getElementById(`finder-${rows[i]?.key}`)

  function move(i: number) {
    mark(i)
    rowAt(i)?.scrollIntoView({ block: "nearest" })
  }

  /** A click marks a row, and the list waits for the second press before it moves. */
  function point(i: number) {
    mark(i)
    const list = rowAt(i)?.closest('[role="listbox"]')
    if (!list) return
    // The arrows may have moved on by then.
    const see = () =>
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
    afterPresses(list, see)
  }

  return {
    query,
    scope,
    translationId,
    translation,
    namesIn,
    booksFailed,
    books,
    namesDue,
    loading,
    failed,
    scheduled,
    rows,
    at,
    row,
    /** The row Enter waits for: the one the operator moved to, or the first answer's top row. */
    pointed: cursor.key === listKey ? row?.key : lead.key === listKey ? lead.row : undefined,
    move,
    point,
  }
}

export type FinderRows = ReturnType<typeof useFinderList>

/** What the keys and buttons do with a row. */
export function rowActions(list: FinderRows, onVerses: (hit: SongHit) => void) {
  const { query, scope, translationId, translation, books, namesDue, loading, row, scheduled } =
    list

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
    const { pointed } = list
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
    if (fresh[0]) return act(fresh[0])
  }

  return { open, send, add, enter }
}

export type RowActions = ReturnType<typeof rowActions>

/** What the mouse does with a row. */
export interface RowDoes {
  point: (r: Row) => void
  send: (r: Row) => void
  add: (r: Row) => void
  open: (r: Row) => void
}

/**
 * The same functions on every render, so a row draws again only when it
 * changes. They act on the list as it was last drawn.
 */
export function useRowDoes(list: FinderRows, actions: RowActions): RowDoes {
  const drawn = useRef({ list, actions })
  useLayoutEffect(() => {
    drawn.current = { list, actions }
  })
  return useMemo(
    () => ({
      point: (r) => drawn.current.list.point(drawn.current.list.rows.indexOf(r)),
      send: (r) => void drawn.current.actions.send(r),
      add: (r) => void drawn.current.actions.add(r),
      open: (r) => drawn.current.actions.open(r),
    }),
    [],
  )
}
