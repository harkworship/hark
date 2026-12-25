import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import type { Book, Song, Verse } from "@/types"

/** A failed lookup is tried again once it is this old. */
export const RETRY_MS = 5000

/**
 * Lookups the finder and the Bible picker read with React's `use()`. Each one
 * is a promise kept by key, so a re-render gets the same promise back and a
 * second look at a chapter costs nothing. A failed lookup settles empty
 * instead of throwing, so a missing translation shows an empty grid rather
 * than an error screen, but it is marked failed, so a screen can tell "could
 * not read" from "nothing there" (`failed`) and ask again (`retry`). The first
 * look after `RETRY_MS` asks again in the background and still gets the empty
 * answer, so the grid does not blank while it waits. Once an answer comes, the
 * next look gets it, and everyone reading `failed` through `useSyncExternalStore`
 * is told, so a retry that lands re-renders them.
 */
function cached<T>(limit: number, empty: T) {
  type Entry = { p: Promise<T>; load: () => Promise<T>; failed?: number; again?: Promise<T> }
  const map = new Map<string, Entry>()
  const failing = (entry: Entry) => (err: unknown) => {
    console.error(err)
    entry.failed = Date.now()
    entry.again = undefined
    changed()
    return empty
  }
  const ask = (key: string, hit: Entry): Promise<T> => {
    hit.again ??= hit.load().then((value) => {
      if (map.get(key) === hit)
        map.set(key, { p: settle(Promise.resolve(value), value), load: hit.load })
      changed()
      return value
    }, failing(hit))
    return hit.again
  }
  const lookup = (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = map.get(key)
    if (hit) {
      // Most recently used goes to the back, so the oldest is dropped first.
      map.delete(key)
      map.set(key, hit)
      if (hit.failed != null && Date.now() - hit.failed >= RETRY_MS) void ask(key, hit)
      return hit.p
    }
    const entry: Entry = { p: Promise.resolve(empty), load }
    const p = load().catch(failing(entry))
    entry.p = p
    void p.then((value) => settle(p, value))
    map.set(key, entry)
    if (map.size > limit) map.delete(map.keys().next().value!)
    return entry.p
  }
  lookup.clear = () => map.clear()
  /** True while the last answer for this key was a failure. */
  lookup.failed = (key: string) => map.get(key)?.failed != null
  /** Ask again now, whatever the window says, and wait for the answer. */
  lookup.retry = (key: string): Promise<T> => {
    const hit = map.get(key)
    return hit && hit.failed != null ? ask(key, hit) : (hit?.p ?? Promise.resolve(empty))
  }
  return lookup
}

/**
 * Mark a promise that has resolved, so React's `use()` reads it at once.
 * Without the marks a first look suspends for a tick: a retry that lands would
 * flash the fallback, and Search would open without its field.
 */
function settle<T>(p: Promise<T>, value: T): Promise<T> {
  return Object.assign(p, { status: "fulfilled" as const, value })
}

const listeners = new Set<() => void>()
function changed() {
  for (const l of listeners) l()
}
function subscribe(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

const books = cached<Book[]>(8, [])
const chapters = cached<Verse[]>(64, [])
const songs = cached<Song | null>(32, null)

export function booksOf(translationId: number): Promise<Book[]> {
  return books(booksKey(translationId), () => invoke<Book[]>("list_books", { translationId }))
}

export function chapterOf(translationId: number, bookNumber: number, chapter: number) {
  return chapters(chapterKey(translationId, bookNumber, chapter), () =>
    invoke<Verse[]>("get_chapter", { translationId, bookNumber, chapter }),
  )
}

const booksKey = (translationId: number) => String(translationId)
const chapterKey = (translationId: number, bookNumber: number, chapter: number) =>
  `${translationId}:${bookNumber}:${chapter}`
const songKey = (hymnalSlug: string, id: number) => `${hymnalSlug}:${id}`

/** Whether the book names for this Bible could not be read. Re-renders when that changes. */
export function useBooksFailed(translationId: number): boolean {
  return useSyncExternalStore(subscribe, () => books.failed(booksKey(translationId)))
}

/** Whether this chapter could not be read. Pass no book while no chapter is shown. */
export function useChapterFailed(translationId: number, bookNumber?: number, chapter?: number) {
  return useSyncExternalStore(subscribe, () =>
    bookNumber == null || chapter == null
      ? false
      : chapters.failed(chapterKey(translationId, bookNumber, chapter)),
  )
}

/** Whether this song could not be read, which is not the same as having no verses. */
export function useSongFailed(hymnalSlug: string, id: number): boolean {
  return useSyncExternalStore(subscribe, () => songs.failed(songKey(hymnalSlug, id)))
}

export const booksFailed = (translationId: number) => books.failed(booksKey(translationId))
export const chapterFailed = (translationId: number, bookNumber: number, chapter: number) =>
  chapters.failed(chapterKey(translationId, bookNumber, chapter))
export const retryBooks = (translationId: number) => books.retry(booksKey(translationId))
export const retryChapter = (translationId: number, bookNumber: number, chapter: number) =>
  chapters.retry(chapterKey(translationId, bookNumber, chapter))
export const retrySong = (hymnalSlug: string, id: number) => songs.retry(songKey(hymnalSlug, id))

export function songOf(hymnalSlug: string, id: number): Promise<Song | null> {
  return songs(songKey(hymnalSlug, id), () =>
    invoke<Song | null>("get_song", { hymnal: hymnalSlug, id }),
  )
}

/** Forget every song looked up, after an import, rename or delete may have changed them. */
export function forgetSongs() {
  songs.clear()
}
