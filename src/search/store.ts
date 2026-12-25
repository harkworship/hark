import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores/bible-store"
import { searchContextWithFuse } from "@/lib/context-search"
import type { Book, MeaningReply, SemanticSearchResult, SongHit, Verse } from "@/types"
import { booksFailed, booksOf, retryBooks } from "./data"
import { bookLabel, pickerStep, referenceText, verseTextQuery } from "@/lib/bible-reference"
import { answerKey } from "./rows"

/** What the finder looks through. */
export type Scope = "all" | "songs" | "bible" | "media" | "slides"

/** A verse by number, the same in every translation. */
export type VersePlace = Pick<Verse, "book_number" | "chapter" | "verse">

export interface SearchState {
  /** Which window is up, if any. */
  open: "finder" | "picker" | null
  query: string
  scope: Scope
  /** The text in the Bible picker's field. Where the picker is follows from it. */
  reference: string
  songs: SongHit[]
  verses: Verse[]
  /** The scope, text and Bible that `songs` and `verses` answer, as `answerKey` writes it. */
  answered: string
  /** Song and verse results for the current text are still on the way. */
  loading: boolean
  /** The last lookup for this text could not be read. Not the same as nothing found. */
  failed: boolean
}

const INITIAL: SearchState = {
  open: null,
  query: "",
  scope: "all",
  reference: "",
  songs: [],
  verses: [],
  answered: answerKey("all", "", 0),
  loading: false,
  failed: false,
}

/** Wait this long after the last key before asking the backend. */
export const TYPE_MS = 120

let state: SearchState = INITIAL
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
/** Bumped by each lookup and each change of text, so only the newest lookup may land. */
let asked = 0
/** The lookup on its way, for `settle`. */
let landing: Promise<void> = Promise.resolve()
/**
 * Bumped when a window opens or closes, when its text or scope changes, and
 * when an action starts. An action that waits on a lookup acts only if this
 * has not moved since it started.
 */
let acts = 0
/** Where focus was when search opened, so closing can hand it back. */
let opener: HTMLElement | null = null
/** Stops watching the active Bible. Set while a window is open. */
let unwatch: (() => void) | undefined
/**
 * Bumped when a window opens or closes, and when the finder's view, text or
 * scope changes. Unlike `acts`, a Bible switch leaves it. A picker still
 * loading its books opens, and a picker's rename lands, only if this has not
 * moved since they started.
 */
let views = 0
/** The Bible whose book names the picker's field is written in. It trails the active Bible while the new books load. */
let namesIn = 0

const bible = () => useBibleStore.getState().activeTranslationId

/**
 * A search window opens. Note where focus was, and watch the active Bible:
 * a switch drops every action on its way, since each one read the old Bible,
 * asks the finder's text again in the new one, and writes the picker's field
 * in the new book names. The switch may come from the picker, a voice command
 * or anywhere else.
 */
function opening() {
  views++
  if (state.open === null) {
    const el = document.activeElement
    opener = el instanceof HTMLElement && el !== document.body ? el : null
  }
  unwatch ??= useBibleStore.subscribe((now, before) => {
    if (now.activeTranslationId === before.activeTranslationId) return
    acts++
    if (state.open === "finder") void lookUp()
    rename()
  })
}

/** The rename on its way, for `named`. */
let naming: Promise<void> = Promise.resolve()

/**
 * A reference written in one Bible's book names, written in another's from
 * the book number. Only the book name changes. The rest stays as typed, so a
 * reference the operator is still typing, such as "John 1:2-", takes the next
 * key where they meant it.
 */
function renamed(reference: string, before: Book[], after: Book[]): string {
  const step = pickerStep(reference, before)
  // A few letters of a book name stay as typed. They filter the new list.
  if (step.kind === "books") return reference
  const book = after.find((b) => b.book_number === step.book.book_number)
  if (!book) return ""
  const name = bookLabel(book.name)
  // The same name, and the text still reads as that book in the new list.
  const again = pickerStep(reference, after)
  const same = again.kind !== "books" && again.book.book_number === book.book_number
  if (same && name === bookLabel(step.book.name)) return reference
  // Book names end in a letter or a mark on one, so the place starts after the
  // last. Dots typed after a short name, as in "Gen. 3:16", go with it, since
  // the name reads the same with them.
  const rest = reference.replace(/^.*[\p{L}\p{M}]\.*/su, "")
  return /^\d/.test(rest) ? `${name} ${rest}` : `${name}${rest}`
}

/**
 * Write the picker's field in the active Bible's book names once both lists
 * of books are in. The field is read then, so a reference typed while they
 * load is written in the new names too. A rename that a newer switch has
 * overtaken does nothing. The newer one renames from the same names. A rename
 * belongs to the picker that started it, so once that picker closes it does
 * nothing. It keeps the place, so actions on their way go on.
 */
function rename() {
  // The finder's field is not a reference. The picker writes its own when it opens.
  if (state.open !== "picker") return
  const from = namesIn
  const to = bible()
  const view = views
  if (from === to) return
  naming = Promise.all([booksOf(from), booksOf(to)]).then(([before, after]) => {
    if (views !== view || namesIn !== from || bible() !== to) return
    namesIn = to
    set({ reference: renamed(state.reference, before, after) })
  })
}

function closing() {
  unwatch?.()
  unwatch = undefined
}

/** Whether an element can take focus back: still in the page and shown. */
function canFocus(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : true
}

function set(patch: Partial<SearchState>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read one slice of search. The selector must return a stored value, not a new object. */
export function useSearch<T>(select: (s: SearchState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}

/** Bible scope also looks for verses by meaning, so a loose paraphrase still finds its verse. */
const MEANING_MIN = 5

/**
 * A meaning hit counts as the answer only above this score. Below it the
 * fuzzy match runs too, so a misspelled quote still finds its verse. The
 * backend mixes in word hits from BM25 scored from 0.75 for rank 0 down to
 * 0.50, and its OR tier matches almost any sentence, so a score of 0.75 or
 * less says nothing about meaning. Only a vector hit closer than that is
 * trusted.
 */
export const MEANING_FLOOR = 0.75

interface Hit {
  verse: Verse
  score: number
}

function asVerse(r: SemanticSearchResult, translationId: number): Verse {
  return {
    // Meaning hits carry no row id. This one is unique per verse.
    id: r.book_number * 1_000_000 + r.chapter * 1_000 + r.verse,
    translation_id: translationId,
    book_number: r.book_number,
    book_name: r.book_name,
    book_abbreviation: "",
    chapter: r.chapter,
    verse: r.verse,
    text: r.verse_text,
  }
}

/** The vector search, when its model is loaded. Hits come back in the translation asked for. */
async function byMeaning(
  q: string,
  translationId: number,
): Promise<{ hits: Hit[]; failed: boolean; wordsFailed: boolean }> {
  let failed = false
  const reply = await invoke<MeaningReply>("semantic_search", {
    query: q,
    limit: 15,
    translationId,
  }).catch(() => {
    failed = true
    return { hits: [], words_failed: false }
  })
  return {
    hits: reply.hits.map((r) => ({ verse: asVerse(r, translationId), score: r.similarity })),
    failed,
    wordsFailed: reply.words_failed,
  }
}

/** A fuzzy match over every verse, for a misspelled line. It is slow, so it runs in a worker. */
async function byLikeness(
  q: string,
  translationId: number,
): Promise<{ verses: Verse[]; failed: boolean }> {
  let failed = false
  const hits = await searchContextWithFuse(q, translationId, 15).catch(() => {
    failed = true
    return []
  })
  return { verses: hits.map((r) => asVerse(r, translationId)), failed }
}

function merge(words: Verse[], meaning: Verse[]): Verse[] {
  const seen = new Set(words.map((v) => `${v.book_number}:${v.chapter}:${v.verse}`))
  return [...words, ...meaning.filter((v) => !seen.has(`${v.book_number}:${v.chapter}:${v.verse}`))]
}

/** What a text in a scope asks the backend for. */
function plan(query: string, scope: Scope) {
  const q = query.trim()
  const wantSongs = q !== "" && (scope === "all" || scope === "songs")
  // A reference such as "John 3:16" has a digit. Verse text is looked up for words only.
  const words = /\d/.test(q) ? "" : verseTextQuery(q)
  const wantVerses = q.length >= 3 && words !== "" && (scope === "all" || scope === "bible")
  const wantMeaning = wantVerses && scope === "bible" && q.length >= MEANING_MIN
  return { q, words, wantSongs, wantVerses, wantMeaning }
}

/** Whether the Bible scope would look for this text by meaning as well as by its words. */
export function searchesByMeaning(query: string): boolean {
  return plan(query, "bible").wantMeaning
}

function lookUp(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  landing = ask(++asked)
  return landing
}

/** Hymns and verse text are looked up in the backend. Media and slides are filtered in place. */
async function ask(id: number) {
  const { scope } = state
  const { q, words, wantSongs, wantVerses, wantMeaning } = plan(state.query, scope)
  const translationId = bible()
  const answered = answerKey(scope, q, translationId)
  if (!wantSongs && !wantVerses) {
    set({ songs: [], verses: [], answered, loading: false, failed: false })
    return
  }
  set({ loading: true })
  const meaningOnWay = wantMeaning ? byMeaning(q, translationId) : undefined
  // A lookup that throws says so, so the finder can tell "could not search" from "nothing found".
  let broke = false
  const failing = () => {
    broke = true
    return []
  }
  const [songs, verses] = await Promise.all([
    wantSongs
      ? invoke<SongHit[]>("find_songs", {
          query: q,
          hymnal: null,
          limit: scope === "songs" ? 40 : 5,
        }).catch(failing)
      : [],
    wantVerses
      ? invoke<Verse[]>("search_verses", {
          query: words,
          translationId,
          limit: scope === "bible" ? 30 : 5,
        }).catch(failing)
      : [],
  ])
  if (id !== asked) return
  if (!meaningOnWay) {
    set({ songs, verses, answered, loading: false, failed: broke })
    return
  }
  // Word hits show while the meaning search runs. Its hits go below them, so
  // the row on top stays put. With no word hits, the meaning hits are the
  // first answer.
  if (verses.length > 0) set({ songs, verses, answered, failed: broke })
  const { hits: meaning, failed: meaningFailed, wordsFailed } = await meaningOnWay
  if (id !== asked) return
  // A broken word search shows the note even when vector hits came back.
  broke = broke || wordsFailed
  const weak = meaning.map((h) => h.verse)
  if (verses.length === 0 && !meaning.some((h) => h.score > MEANING_FLOOR)) {
    // The fuzzy match can take a while, longer when it loads the translation
    // first. The weak meaning hits show meanwhile and stay, after the fuzzy ones.
    set({ songs, verses: weak, answered, failed: broke })
    const { verses: likeness, failed: likenessFailed } = await byLikeness(q, translationId)
    if (id !== asked) return
    const all = merge(likeness, weak)
    // The meaning model may simply not be installed, so its failure alone
    // is not one. It counts when the fuzzy match failed too and nothing came.
    const dry = all.length === 0 && likenessFailed && meaningFailed
    set({ verses: all, loading: false, failed: broke || dry })
    return
  }
  set({ songs, verses: merge(verses, weak), answered, loading: false, failed: broke })
}

export const search = {
  get: () => state,

  /**
   * Start an action that has to wait, such as a send that loads its chapter
   * first. The check it returns turns false once the window closes, its text
   * changes or a newer action starts.
   */
  begin(): () => boolean {
    const mine = ++acts
    return () => mine === acts
  },

  /**
   * Drop every action on its way, because the view changed under it, as when
   * the finder opens a song's verses or goes back.
   */
  drop() {
    acts++
    views++
  },

  openFinder(opts: { scope?: Scope; query?: string } = {}) {
    opening()
    acts++
    set({
      open: "finder",
      scope: opts.scope ?? "all",
      query: opts.query ?? state.query,
    })
    void lookUp()
  },

  /**
   * Open the Bible picker at a typed reference, at a verse given by number,
   * or else at the last verse picked. A verse may come from another
   * translation, so its place is written in the active translation's book
   * names, once they load. If the Bible changes meanwhile, the picker still
   * opens and the place is written again. A handoff from the finder is
   * dropped if the finder's text, scope or view changes first.
   */
  openPicker(at?: string | VersePlace) {
    const { selectedVerse, activeTranslationId: id } = useBibleStore.getState()
    opening()
    acts++
    const place = typeof at === "string" ? null : (at ?? selectedVerse)
    if (!place) {
      namesIn = id
      set({ open: "picker", reference: typeof at === "string" ? at : "" })
      return
    }
    const mine = views
    // A failed read of the book names is tried once more before the picker
    // opens, so it does not open with no place.
    void booksOf(id)
      .then((books) => (booksFailed(id) ? retryBooks(id) : books))
      .then((books) => {
        // Closed, the finder opened instead, or the finder moved on.
        if (mine !== views) return
        const book = books.find((b) => b.book_number === place.book_number)
        namesIn = id
        set({
          open: "picker",
          reference: book ? referenceText(book, place.chapter, place.verse) : "",
        })
        rename()
      })
  },

  close() {
    clearTimeout(timer)
    timer = undefined
    asked++
    acts++
    views++
    closing()
    set({ open: null, loading: false, failed: false })
  },

  /**
   * For a window's `onCloseAutoFocus`. Hand focus back to where it was when
   * search opened, so Enter does not fall through to Take. When one window
   * hands over to the other, the new one takes focus, so this leaves it.
   */
  returnFocus(e: Event) {
    e.preventDefault()
    if (state.open !== null) return
    const el = opener
    opener = null
    if (el && canFocus(el)) el.focus()
  },

  setQuery(query: string) {
    if (query !== state.query) {
      acts++
      views++
    }
    const { scope } = state
    if (answerKey(scope, query, 0) === answerKey(scope, state.query, 0)) {
      set({ query })
      return
    }
    clearTimeout(timer)
    timer = undefined
    // Whatever is on its way answers the old text.
    asked++
    const { wantSongs, wantVerses } = plan(query, scope)
    if (!wantSongs && !wantVerses) {
      set({
        query,
        songs: [],
        verses: [],
        answered: answerKey(scope, query, bible()),
        loading: false,
        failed: false,
      })
      return
    }
    set({ query, loading: true, failed: false })
    timer = setTimeout(() => void lookUp(), TYPE_MS)
  },

  /**
   * Resolves once every lookup for the text in the field is in, the meaning
   * search and fuzzy match too, or the text moves on. A lookup still waiting
   * for typing to pause runs now. Enter waits on it when only those can find
   * the verse.
   */
  async settle(): Promise<void> {
    if (timer !== undefined) void lookUp()
    while (state.loading) {
      const waiting = landing
      await waiting
      if (waiting === landing) return
    }
  },

  /**
   * Resolves once the songs and verses answer the text in the field, or the
   * window closes. Unlike `settle`, it does not wait for the meaning search
   * or the fuzzy match, whose hits land later.
   */
  answered(): Promise<void> {
    if (timer !== undefined) void lookUp()
    return new Promise((done) => {
      const check = () => {
        if (state.loading && state.answered !== answerKey(state.scope, state.query, bible())) return
        listeners.delete(check)
        done()
      }
      listeners.add(check)
      check()
    })
  },

  setScope(scope: Scope) {
    if (scope === state.scope) return
    acts++
    views++
    set({ scope, failed: false })
    void lookUp()
  },

  /** Ask again for the text in the field, as the Try again button does. */
  retry() {
    acts++
    void lookUp()
  },

  /**
   * Resolves once the renames on their way have landed, so the picker's field
   * is written in the active Bible's book names, or the picker closed.
   */
  async named(): Promise<void> {
    for (;;) {
      const waiting = naming
      await waiting
      if (waiting === naming) return
    }
  },

  setReference(reference: string) {
    if (reference !== state.reference) acts++
    set({ reference })
  },

  /** Tests only. */
  reset() {
    clearTimeout(timer)
    timer = undefined
    asked++
    acts++
    views++
    namesIn = 0
    closing()
    opener = null
    state = INITIAL
    for (const l of listeners) l()
  },
}
