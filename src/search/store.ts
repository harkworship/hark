import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores/bible-store"
import { searchContextWithFuse } from "@/lib/context-search"
import type { SemanticSearchResult, SongHit, Verse } from "@/types"
import { booksOf } from "./data"
import { referenceText, verseTextQuery } from "./reference"
import { answerKey } from "./rows"

/** What the finder looks through. */
export type Scope = "all" | "songs" | "bible" | "media" | "slides"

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

const bible = () => useBibleStore.getState().activeTranslationId

/**
 * A search window opens. Note where focus was, and watch the active Bible:
 * a switch drops every action on its way, since each one read the old Bible,
 * and asks the finder's text again in the new one.
 */
function opening() {
  if (state.open === null) {
    const el = document.activeElement
    opener = el instanceof HTMLElement && el !== document.body ? el : null
  }
  unwatch ??= useBibleStore.subscribe((now, before) => {
    if (now.activeTranslationId === before.activeTranslationId) return
    acts++
    if (state.open === "finder") void lookUp()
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
async function byMeaning(q: string, translationId: number): Promise<Hit[]> {
  const hits = await invoke<SemanticSearchResult[]>("semantic_search", {
    query: q,
    limit: 15,
    translationId,
  }).catch(() => [])
  return hits.map((r) => ({ verse: asVerse(r, translationId), score: r.similarity }))
}

/** A fuzzy match over every verse, for a misspelled line. It is slow, so it runs in a worker. */
async function byLikeness(q: string, translationId: number): Promise<Verse[]> {
  const hits = await searchContextWithFuse(q, translationId, 15).catch(() => [])
  return hits.map((r) => asVerse(r, translationId))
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
  return { q, words, wantSongs, wantVerses }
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
  const { q, words, wantSongs, wantVerses } = plan(state.query, scope)
  const translationId = bible()
  const answered = answerKey(scope, q, translationId)
  if (!wantSongs && !wantVerses) {
    set({ songs: [], verses: [], answered, loading: false })
    return
  }
  set({ loading: true })
  const wantMeaning = wantVerses && scope === "bible" && q.length >= MEANING_MIN
  const [songs, verses, meaning] = await Promise.all([
    wantSongs
      ? invoke<SongHit[]>("find_songs", {
          query: q,
          hymnal: null,
          limit: scope === "songs" ? 40 : 5,
        }).catch(() => [])
      : [],
    wantVerses
      ? invoke<Verse[]>("search_verses", {
          query: words,
          translationId,
          limit: scope === "bible" ? 30 : 5,
        }).catch(() => [])
      : [],
    wantMeaning ? byMeaning(q, translationId) : [],
  ])
  if (id !== asked) return
  let extra = meaning.map((h) => h.verse)
  if (wantMeaning && verses.length === 0 && !meaning.some((h) => h.score > MEANING_FLOOR)) {
    // The weak meaning hits stay, after the fuzzy ones.
    extra = merge(await byLikeness(q, translationId), extra)
    if (id !== asked) return
  }
  set({ songs, verses: merge(verses, extra), answered, loading: false })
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
   * Open the Bible picker at a reference, or at the last verse picked. That
   * verse may come from another translation, so its place is written in the
   * active translation's book names, once they load.
   */
  openPicker(reference?: string) {
    const { selectedVerse: last, activeTranslationId } = useBibleStore.getState()
    opening()
    const live = search.begin()
    if (reference != null || !last) {
      set({ open: "picker", reference: reference ?? "" })
      return
    }
    void booksOf(activeTranslationId).then((books) => {
      if (!live()) return
      const book = books.find((b) => b.book_number === last.book_number)
      set({ open: "picker", reference: book ? referenceText(book, last.chapter, last.verse) : "" })
    })
  },

  close() {
    clearTimeout(timer)
    timer = undefined
    asked++
    acts++
    closing()
    set({ open: null, loading: false })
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
    if (query !== state.query) acts++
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
      })
      return
    }
    set({ query, loading: true })
    timer = setTimeout(() => void lookUp(), TYPE_MS)
  },

  /**
   * Resolves once the songs and verses answer the text in the field, or the
   * text moves on. A lookup still waiting for typing to pause runs now.
   */
  async settle(): Promise<void> {
    if (timer !== undefined) void lookUp()
    while (state.loading) {
      const waiting = landing
      await waiting
      if (waiting === landing) return
    }
  },

  setScope(scope: Scope) {
    if (scope === state.scope) return
    acts++
    set({ scope })
    void lookUp()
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
    closing()
    opener = null
    state = INITIAL
    for (const l of listeners) l()
  },
}
