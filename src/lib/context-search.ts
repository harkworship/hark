import { invoke } from "@tauri-apps/api/core"
import type { SemanticSearchResult } from "@/types/detection"
import type { FuzzyReply, FuzzyRequest, VerseRow } from "./context-search-index"

const DEFAULT_LIMIT = 15
/** The worker holds a whole Bible. Let it go after this long without a search. */
export const IDLE_MS = 60_000

let worker: Worker | null = null
/** The translation the worker holds, or is about to. Searches at the same time share its download. */
let loaded: { translationId: number; ready: Promise<void> } | null = null
let idle: ReturnType<typeof setTimeout> | undefined
let nextId = 0
const waiting = new Map<
  number,
  { done: (hits: SemanticSearchResult[]) => void; fail: (why: Error) => void }
>()
/** Searches run one at a time. One that is no longer the newest by its turn is skipped. */
let turn: Promise<unknown> = Promise.resolve()
let newest = 0

function start(): Worker {
  if (worker) return worker
  const w = new Worker(new URL("./context-search.worker.ts", import.meta.url), { type: "module" })
  w.addEventListener("message", (e: MessageEvent<FuzzyReply>) => {
    waiting.get(e.data.id)?.done(e.data.hits)
    waiting.delete(e.data.id)
  })
  w.addEventListener("error", (e) => {
    console.error(e)
    for (const { fail } of waiting.values()) fail(new Error("The search stopped"))
    waiting.clear()
    clearContextSearchCache()
  })
  worker = w
  return w
}

function post(msg: FuzzyRequest) {
  start().postMessage(msg)
}

function load(translationId: number): Promise<void> {
  if (loaded?.translationId === translationId) return loaded.ready
  const entry = { translationId, ready: Promise.resolve() }
  loaded = entry
  entry.ready = invoke<VerseRow[]>("get_translation_verses_for_search", { translationId }).then(
    (rows) => {
      // Another translation, or a clear, came in while these downloaded.
      if (loaded !== entry) throw new Error("A newer search took over")
      post({ type: "load", rows })
    },
  )
  entry.ready.catch(() => {
    if (loaded === entry) loaded = null
  })
  return entry.ready
}

function ask(query: string, limit: number): Promise<SemanticSearchResult[]> {
  const id = ++nextId
  return new Promise((done, fail) => {
    waiting.set(id, { done, fail })
    post({ type: "search", id, query, limit })
  })
}

/** Stop the worker and let its index go. The next search downloads the verses again. */
export function clearContextSearchCache() {
  clearTimeout(idle)
  worker?.terminate()
  worker = null
  loaded = null
  for (const { done } of waiting.values()) done([])
  waiting.clear()
}

/**
 * A fuzzy match over every verse of a translation, for a line typed with a
 * misspelling. Fuse takes seconds on a whole Bible, so it runs in a worker.
 */
export async function searchContextWithFuse(
  query: string,
  translationId: number,
  limit = DEFAULT_LIMIT,
): Promise<SemanticSearchResult[]> {
  const normalized = query.toLowerCase().replace(/\s+/g, " ").trim()
  if (normalized.length < 2) return []
  const ticket = ++newest
  clearTimeout(idle)
  try {
    await load(translationId)
    const mine = turn.then(() => (ticket === newest ? ask(normalized, limit) : []))
    turn = mine.catch(() => {})
    return await mine
  } finally {
    // Also after a failed load, so a worker left from an earlier search still goes.
    if (ticket === newest) {
      clearTimeout(idle)
      idle = setTimeout(clearContextSearchCache, IDLE_MS)
    }
  }
}
