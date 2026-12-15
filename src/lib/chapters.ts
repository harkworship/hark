import { invoke } from "@tauri-apps/api/core"
import type { Verse } from "@/types"

/**
 * Chapters as the Bible database gives them, by translation. Reading on
 * through a chapter in Preview or on screen asks for it once, and the Slides
 * piece draws its rows from the same copy. Only the few read most recently
 * are kept, and the Slides piece reads the ones it shows each time a chapter
 * loads, so a chapter on screen is never the one dropped.
 */
const loaded = new Map<string, Verse[]>()
const requests = new Map<string, Promise<Verse[]>>()
/** Chapters whose last request failed, until one succeeds. */
const failed = new Set<string>()
const listeners = new Set<() => void>()
const KEEP = 12

const keyOf = (translationId: number, bookNumber: number, chapter: number) =>
  `${translationId}:${bookNumber}:${chapter}`

/** A chapter already loaded, or undefined. Reading it keeps it. */
export function cachedChapter(
  translationId: number,
  bookNumber: number,
  chapter: number,
): Verse[] | undefined {
  const key = keyOf(translationId, bookNumber, chapter)
  const verses = loaded.get(key)
  if (verses) {
    // The newest read goes last, so the oldest read is the first dropped.
    loaded.delete(key)
    loaded.set(key, verses)
  }
  return verses
}

/**
 * Whether the last request for a chapter failed. Only an explicit load tries
 * again, so a reader that only peeks doesn't ask the database over and over.
 */
export function chapterFailed(translationId: number, bookNumber: number, chapter: number): boolean {
  return failed.has(keyOf(translationId, bookNumber, chapter))
}

/** Load a chapter. Calls for the same chapter share one request. */
export function fetchChapter(
  translationId: number,
  bookNumber: number,
  chapter: number,
): Promise<Verse[]> {
  const key = keyOf(translationId, bookNumber, chapter)
  const have = loaded.get(key)
  if (have) return Promise.resolve(have)
  const pending = requests.get(key)
  if (pending) return pending
  const request = invoke<Verse[]>("get_chapter", { translationId, bookNumber, chapter })
    .then((verses) => {
      if (!Array.isArray(verses)) throw new Error("Chapter response wasn't a list of verses")
      loaded.set(key, verses)
      if (loaded.size > KEEP) loaded.delete(loaded.keys().next().value!)
      failed.delete(key)
      for (const fn of listeners) fn()
      return verses
    })
    .catch((err: unknown) => {
      failed.add(key)
      for (const fn of listeners) fn()
      throw err
    })
    .finally(() => requests.delete(key))
  requests.set(key, request)
  return request
}

/** Hear when a chapter finishes loading, or fails to. */
export function onChapterLoaded(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Forget every chapter, for tests. */
export function forgetChapters(): void {
  loaded.clear()
  requests.clear()
  failed.clear()
}
