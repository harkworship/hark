import { create } from "zustand"

/** Lifecycle of the rolling sermon summary. */
export type SummaryStatus = "idle" | "updating" | "error"

interface SermonSummaryState {
  /** The Sermon toggle on the transcript panel. */
  enabled: boolean
  status: SummaryStatus
  /** Latest full prose summary ("" until the first run). */
  summaryText: string
  /** The same summary split into paragraphs, the points. One slide each on Present. */
  paragraphs: string[]
  /** Which points hold the operator's own wording. Lines up with `paragraphs`. */
  mine: boolean[]
  /**
   * Each point's id, lined up with `paragraphs`. It stays with the point
   * through edits, drops and rewrites, so its slide keeps its id when the
   * summary is presented again.
   */
  ids: string[]
  /** Epoch ms of the last successful refresh; null before the first. */
  lastUpdatedAt: number | null
  /** Final-transcript word count at the last successful refresh. */
  wordCountAtLastRun: number
  errorMessage: string | null
  /**
   * Stable deck id for "Present". Generated once per app session, so
   * re-presenting updates the same schedule item instead of adding another.
   */
  presentationId: string
  /** Bumped by reset(), so a reply asked for before a new transcription can be told apart. */
  generation: number
  /** Bumped by every edit the operator makes, so a reply asked for before it does not undo it. */
  revision: number

  setEnabled: (enabled: boolean) => void
  setStatus: (status: SummaryStatus) => void
  applyResult: (text: string, paragraphs: string[], wordCount: number, now: number) => void
  setError: (message: string) => void
  reset: () => void
  /**
   * Replace point `index`, if it still reads `was`. A rewrite that landed
   * while the operator was typing moves the points, so this refuses and
   * returns false rather than overwrite the wrong one.
   */
  editPoint: (index: number, was: string, text: string) => boolean
  /** Add the operator's own point at the end. */
  addPoint: (text: string) => boolean
  /** Take point `index` out, if it still reads `was`. */
  dropPoint: (index: number, was: string) => boolean
  /**
   * Undo: put back the points from before an edit, if nothing has changed
   * them since. `after` is the `paragraphs` array the edit left.
   */
  restorePoints: (before: Points, after: string[]) => boolean
}

/** The points, which of them are the operator's, and their ids, as one snapshot. */
export interface Points {
  paragraphs: string[]
  mine: boolean[]
  ids: string[]
}

const newId = () => crypto.randomUUID()

/** The summary text the model gets back as its prior summary, rebuilt from the points. */
function joined(paragraphs: string[]): string {
  return paragraphs.join("\n\n")
}

/**
 * Lay a rewrite over the points, keeping the operator's wording. A point they
 * edited keeps its place and its id. If the rewrite came back shorter, their
 * points go on the end, so their words are never lost.
 *
 * A rewritten point keeps the id of the old point with the same words, so a
 * point that only moved keeps its slide. Words that are new, or that more than
 * one point shares, take a new id. An id never passes to different words, so a
 * point on air never changes under the room.
 */
export function keepMine(rewrite: string[], old: Points): Points {
  const paragraphs = rewrite.map((p, i) => (old.mine[i] ? old.paragraphs[i]! : p))
  const mine = rewrite.map((_, i) => old.mine[i] === true)
  const tally = (texts: string[], skip: boolean[]) => {
    const n = new Map<string, number>()
    texts.forEach((t, i) => skip[i] || n.set(t.trim(), (n.get(t.trim()) ?? 0) + 1))
    return n
  }
  const before = tally(old.paragraphs, old.mine)
  const after = tally(paragraphs, mine)
  const idOf = new Map<string, string>()
  old.paragraphs.forEach((t, i) => old.mine[i] || idOf.set(t.trim(), old.ids[i]!))
  const ids = paragraphs.map((p, i) => {
    if (mine[i]) return old.ids[i]!
    const t = p.trim()
    return before.get(t) === 1 && after.get(t) === 1 ? idOf.get(t)! : newId()
  })
  for (let i = rewrite.length; i < old.paragraphs.length; i++) {
    if (!old.mine[i]) continue
    paragraphs.push(old.paragraphs[i]!)
    mine.push(true)
    ids.push(old.ids[i]!)
  }
  return { paragraphs, mine, ids }
}

const initialPresentationId = crypto.randomUUID()

export const useSermonSummaryStore = create<SermonSummaryState>((set, get) => ({
  enabled: false,
  status: "idle",
  summaryText: "",
  paragraphs: [],
  mine: [],
  ids: [],
  lastUpdatedAt: null,
  wordCountAtLastRun: 0,
  errorMessage: null,
  presentationId: initialPresentationId,
  generation: 0,
  revision: 0,

  setEnabled: (enabled) => set({ enabled }),
  setStatus: (status) => set({ status }),
  applyResult: (text, rewrite, wordCountAtLastRun, lastUpdatedAt) => {
    const points = keepMine(rewrite, get())
    set({
      ...points,
      summaryText: points.mine.includes(true) ? joined(points.paragraphs) : text,
      wordCountAtLastRun,
      lastUpdatedAt,
      status: "idle",
      errorMessage: null,
    })
  },
  setError: (errorMessage) => set({ status: "error", errorMessage }),
  reset: () =>
    set((state) => ({
      status: "idle",
      summaryText: "",
      paragraphs: [],
      mine: [],
      ids: [],
      lastUpdatedAt: null,
      wordCountAtLastRun: 0,
      errorMessage: null,
      // Preserve enabled and presentationId
      enabled: state.enabled,
      presentationId: state.presentationId,
      generation: state.generation + 1,
    })),
  editPoint: (index, was, text) => {
    const { paragraphs, mine, ids } = get()
    const next = text.trim()
    if (paragraphs[index] !== was || !next) return false
    if (next === was) return true
    commit(set, {
      paragraphs: paragraphs.map((p, i) => (i === index ? next : p)),
      mine: mine.map((m, i) => i === index || m),
      ids,
    })
    return true
  },
  addPoint: (text) => {
    const { paragraphs, mine, ids } = get()
    const next = text.trim()
    if (!next) return false
    commit(set, {
      paragraphs: [...paragraphs, next],
      mine: [...mine, true],
      ids: [...ids, newId()],
    })
    return true
  },
  dropPoint: (index, was) => {
    const { paragraphs, mine, ids } = get()
    if (paragraphs[index] !== was) return false
    commit(set, {
      paragraphs: paragraphs.filter((_, i) => i !== index),
      mine: mine.filter((_, i) => i !== index),
      ids: ids.filter((_, i) => i !== index),
    })
    return true
  },
  restorePoints: (before, after) => {
    if (get().paragraphs !== after) return false
    commit(set, before)
    return true
  },
}))

/** Save an edit to the points and mark that the operator changed them. */
function commit(
  set: (fn: (s: SermonSummaryState) => Partial<SermonSummaryState>) => void,
  points: Points,
) {
  set((s) => ({ ...points, summaryText: joined(points.paragraphs), revision: s.revision + 1 }))
}

export const REFRESH_MIN_NEW_WORDS = 150
export const REFRESH_MIN_INTERVAL_MS = 60_000

/**
 * Should the rolling loop call the summarizer now? It is pure so the cadence
 * rules can be unit tested. At most one call is in flight, there must be enough
 * new material, and enough time must have passed since the last run. The first
 * run skips the clock and only the word count decides.
 */
export function shouldRefresh(
  s: Pick<SermonSummaryState, "status" | "lastUpdatedAt" | "wordCountAtLastRun">,
  now: number,
  finalWordCount: number,
): boolean {
  if (s.status === "updating") return false
  if (finalWordCount - s.wordCountAtLastRun < REFRESH_MIN_NEW_WORDS) return false
  if (s.lastUpdatedAt !== null && now - s.lastUpdatedAt < REFRESH_MIN_INTERVAL_MS) return false
  return true
}
