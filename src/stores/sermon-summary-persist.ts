/**
 * The sermon summary draft on disk, in sermon-summary.json: the points of the
 * sermon in progress, with the operator's own wording, and the summaries of
 * earlier sermons that were neither saved nor dismissed. A reload or a quit
 * before Save does not lose them. On the next launch the draft comes back as
 * an earlier summary, never merged into a new sermon.
 */
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import {
  useSermonSummaryStore,
  type EarlierSummary,
  type Mine,
} from "@/stores/sermon-summary-store"

const FILE = "sermon-summary.json"
const SAVE_DEBOUNCE_MS = 500

interface DraftFile {
  /** The sermon in progress when the file was written, if it had unsaved points. */
  current: Omit<EarlierSummary, "id" | "generation" | "draft"> | null
  earlier: Omit<EarlierSummary, "id" | "generation">[]
}

let file: Store | null = null
let hydration: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<boolean> = Promise.resolve(true)

const isStrings = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((v) => typeof v === "string")
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null

function isMine(x: unknown): x is Mine | null {
  return x === null || (isObject(x) && (x.replaced === null || typeof x.replaced === "string"))
}

/** A saved summary, or null when its shape is wrong. */
function readSummary(x: unknown): Omit<EarlierSummary, "id" | "generation" | "draft"> | null {
  if (!isObject(x) || !isStrings(x.paragraphs) || !isStrings(x.ids) || !isStrings(x.dropped))
    return null
  if (!Array.isArray(x.mine) || !x.mine.every(isMine)) return null
  const n = x.paragraphs.length
  if (x.mine.length !== n || x.ids.length !== n) return null
  if (typeof x.startedAt !== "number" || typeof x.words !== "number") return null
  return {
    paragraphs: x.paragraphs,
    mine: x.mine as (Mine | null)[],
    ids: x.ids,
    dropped: x.dropped,
    startedAt: x.startedAt,
    // Drafts written before titles existed have none.
    title: typeof x.title === "string" ? x.title : "",
    words: x.words,
  }
}

/** What the file should hold for the store as it is now. */
function snapshot(): DraftFile {
  const s = useSermonSummaryStore.getState()
  const unsaved = s.paragraphs.length > 0 && s.paragraphs.join("\n\n") !== s.savedText
  return {
    current: unsaved
      ? {
          paragraphs: s.paragraphs,
          mine: s.mine,
          ids: s.ids,
          dropped: s.dropped,
          startedAt: s.startedAt ?? Date.now(),
          title: s.title,
          words: s.wordCountAtLastRun,
        }
      : null,
    earlier: s.earlier.map((e) => ({
      paragraphs: e.paragraphs,
      mine: e.mine,
      ids: e.ids,
      dropped: e.dropped,
      startedAt: e.startedAt,
      title: e.title,
      words: e.words,
      draft: e.draft,
    })),
  }
}

async function persist(): Promise<boolean> {
  let saved = false
  await saveOrReport(FILE, "sermon summary draft", async () => {
    if (!file) return
    await file.set("draft", snapshot())
    await file.save()
    saved = true
  })
  return saved
}

/**
 * Load the draft once, then save it a moment after each change. A draft the
 * last session left comes back as an earlier summary. A file that does not
 * load rejects before any write, so it is never written over and startup
 * reports it.
 */
export function hydrateSermonSummary(): Promise<void> {
  hydration ??= (async () => {
    const opened = await openStore(FILE)
    const saved = await opened.get<unknown>("draft")
    const restored: EarlierSummary[] = []
    if (saved !== undefined && saved !== null) {
      if (!isObject(saved)) throw new Error("The saved sermon summary draft is not a record")
      const list: unknown[] = Array.isArray(saved.earlier) ? saved.earlier : []
      if (saved.earlier !== undefined && !Array.isArray(saved.earlier))
        throw new Error("The earlier summaries in the saved draft are not a list")
      for (const [i, item] of list.entries()) {
        const summary = readSummary(item)
        if (!summary) throw new Error(`Earlier summary ${i + 1} in the saved draft is not valid`)
        restored.push({
          ...summary,
          id: crypto.randomUUID(),
          generation: null,
          draft: isObject(item) && item.draft === true,
        })
      }
      if (saved.current !== undefined && saved.current !== null) {
        const summary = readSummary(saved.current)
        if (!summary) throw new Error("The sermon summary in the saved draft is not valid")
        // It was never saved or ended cleanly, so say it may miss the end.
        restored.push({ ...summary, id: crypto.randomUUID(), generation: null, draft: true })
      }
    }
    file = opened
    if (restored.length > 0) {
      useSermonSummaryStore.setState((s) => ({ earlier: [...restored, ...s.earlier] }))
    }
    useSermonSummaryStore.subscribe((s, prev) => {
      if (
        s.paragraphs === prev.paragraphs &&
        s.mine === prev.mine &&
        s.ids === prev.ids &&
        s.dropped === prev.dropped &&
        s.title === prev.title &&
        s.earlier === prev.earlier &&
        s.savedText === prev.savedText
      )
        return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(persist)
      }, SAVE_DEBOUNCE_MS)
    })
    // The draft read from the file now sits in earlier, so write it that way.
    if (restored.length > 0) {
      pendingSave = pendingSave.then(persist)
    }
  })()
  return hydration
}

/**
 * Write the draft now if a write is waiting, and wait for it. Resolves false
 * when the write failed. Used before the window closes or reloads.
 */
export function flushSermonSummary(): Promise<boolean> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(persist)
  }
  return pendingSave
}
