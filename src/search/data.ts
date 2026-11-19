import { invoke } from "@tauri-apps/api/core"
import type { Book, Song, Verse } from "@/types"

/** A failed lookup is tried again once it is this old. */
export const RETRY_MS = 5000

/**
 * Lookups the finder and the Bible picker read with React's `use()`. Each one
 * is a promise kept by key, so a re-render gets the same promise back and a
 * second look at a chapter costs nothing. A failed lookup settles empty
 * instead of throwing, so a missing translation shows an empty grid rather
 * than an error screen. The first look after `RETRY_MS` asks again in the
 * background and still gets the empty answer, so the grid does not blank
 * while it waits. Once an answer comes, the next look gets it.
 */
function cached<T>(limit: number, empty: T) {
  type Entry = { p: Promise<T>; failed?: number }
  const map = new Map<string, Entry>()
  const failing = (entry: Entry) => (err: unknown) => {
    console.error(err)
    entry.failed = Date.now()
    return empty
  }
  const lookup = (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = map.get(key)
    if (hit) {
      // Most recently used goes to the back, so the oldest is dropped first.
      map.delete(key)
      map.set(key, hit)
      if (hit.failed != null && Date.now() - hit.failed >= RETRY_MS) {
        hit.failed = undefined
        load().then((value) => {
          if (map.get(key) === hit) map.set(key, { p: Promise.resolve(value) })
        }, failing(hit))
      }
      return hit.p
    }
    const entry: Entry = { p: Promise.resolve(empty) }
    entry.p = load().catch(failing(entry))
    map.set(key, entry)
    if (map.size > limit) map.delete(map.keys().next().value!)
    return entry.p
  }
  lookup.clear = () => map.clear()
  return lookup
}

const books = cached<Book[]>(8, [])
const chapters = cached<Verse[]>(64, [])
const songs = cached<Song | null>(32, null)

export function booksOf(translationId: number): Promise<Book[]> {
  return books(String(translationId), () => invoke<Book[]>("list_books", { translationId }))
}

export function chapterOf(translationId: number, bookNumber: number, chapter: number) {
  return chapters(`${translationId}:${bookNumber}:${chapter}`, () =>
    invoke<Verse[]>("get_chapter", { translationId, bookNumber, chapter }),
  )
}

export function songOf(hymnalSlug: string, id: number): Promise<Song | null> {
  return songs(`${hymnalSlug}:${id}`, () =>
    invoke<Song | null>("get_song", { hymnal: hymnalSlug, id }),
  )
}

/** Forget every song looked up, after an import, rename or delete may have changed them. */
export function forgetSongs() {
  songs.clear()
}
