import { invoke } from "@tauri-apps/api/core"
import type { Book, Song, Verse } from "@/types"

/**
 * Lookups the finder and the Bible picker read with React's `use()`. Each one
 * is a promise kept by key, so a re-render gets the same promise back and a
 * second look at a chapter costs nothing. A failed lookup settles empty
 * instead of throwing, so a missing translation shows an empty grid rather
 * than an error screen. The empty result stays, so typing does not refetch it
 * on every key.
 */
function cached<T>(limit: number, empty: T) {
  const map = new Map<string, Promise<T>>()
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = map.get(key)
    if (hit) {
      // Most recently used goes to the back, so the oldest is dropped first.
      map.delete(key)
      map.set(key, hit)
      return hit
    }
    const p = load().catch((err: unknown) => {
      console.error(err)
      return empty
    })
    map.set(key, p)
    if (map.size > limit) map.delete(map.keys().next().value!)
    return p
  }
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
