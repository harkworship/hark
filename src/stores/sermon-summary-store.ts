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
  /** Which points hold the operator's own wording, null for Hark's. Lines up with `paragraphs`. */
  mine: (Mine | null)[]
  /** Points the operator dropped this session, so a rewrite leaves them out. */
  dropped: string[]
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

/** A point in the operator's wording. */
export interface Mine {
  /** Hark's wording this point took the place of, or null for a point they added. */
  replaced: string | null
}

/** The points, which of them are the operator's and what they dropped, as one snapshot. */
export interface Points {
  paragraphs: string[]
  mine: (Mine | null)[]
  dropped: string[]
}

/** The summary text the model gets back as its prior summary, rebuilt from the points. */
function joined(paragraphs: string[]): string {
  return paragraphs.join("\n\n")
}

/** The words of a point that carry its meaning, lower case. */
function words(text: string): Set<string> {
  const all = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  const long = all.filter((w) => w.length > 3)
  return new Set(long.length > 0 ? long : all)
}

/**
 * Whether two points say much the same thing: most of their longer words are
 * shared. Two different points of one sermon share some words, but not most.
 */
export function samePoint(a: string, b: string): boolean {
  const x = words(a)
  const y = words(b)
  if (x.size === 0 || y.size === 0) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return (2 * shared) / (x.size + y.size) >= 0.6
}

/**
 * Lay a rewrite over the points, keeping the operator's wording. The model is
 * asked to keep their points and leave out the ones they dropped, so a point
 * in the rewrite that matches one of theirs, or the wording they replaced,
 * takes their wording. Points they dropped stay out. Their points the rewrite
 * left out go back at their old place, in front of whatever is there now, so
 * their words are never lost and no new point is overwritten.
 */
export function keepMine(rewrite: string[], old: Points): Points {
  const theirs = old.paragraphs.flatMap((text, at) => {
    const mark = old.mine[at]
    return mark ? [{ text, mark, at }] : []
  })
  const placed = new Set<(typeof theirs)[number]>()
  const paragraphs: string[] = []
  const mine: (Mine | null)[] = []
  for (const p of rewrite) {
    const own = theirs.find(
      (t) =>
        !placed.has(t) &&
        (samePoint(p, t.text) || (t.mark.replaced !== null && samePoint(p, t.mark.replaced))),
    )
    if (own) {
      placed.add(own)
      paragraphs.push(own.text)
      mine.push(own.mark)
    } else if (!old.dropped.some((d) => samePoint(p, d))) {
      paragraphs.push(p)
      mine.push(null)
    }
  }
  for (const t of theirs) {
    if (placed.has(t)) continue
    const at = Math.min(t.at, paragraphs.length)
    paragraphs.splice(at, 0, t.text)
    mine.splice(at, 0, t.mark)
  }
  return { paragraphs, mine, dropped: old.dropped }
}

/** What the model is told to keep word for word, and to leave out. */
export function guidance(s: Points): { keep: string[]; leaveOut: string[] } {
  return { keep: s.paragraphs.filter((_, i) => s.mine[i]), leaveOut: s.dropped }
}

const initialPresentationId = crypto.randomUUID()

export const useSermonSummaryStore = create<SermonSummaryState>((set, get) => ({
  enabled: false,
  status: "idle",
  summaryText: "",
  paragraphs: [],
  mine: [],
  dropped: [],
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
    const asWritten =
      points.paragraphs.length === rewrite.length &&
      points.paragraphs.every((p, i) => p === rewrite[i])
    set({
      ...points,
      summaryText: asWritten ? text : joined(points.paragraphs),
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
      dropped: [],
      lastUpdatedAt: null,
      wordCountAtLastRun: 0,
      errorMessage: null,
      // Preserve enabled and presentationId
      enabled: state.enabled,
      presentationId: state.presentationId,
      generation: state.generation + 1,
    })),
  editPoint: (index, was, text) => {
    const { paragraphs, mine, dropped } = get()
    const next = text.trim()
    if (paragraphs[index] !== was || !next) return false
    if (next === was) return true
    commit(set, {
      paragraphs: paragraphs.map((p, i) => (i === index ? next : p)),
      mine: mine.map((m, i) => (i === index ? (m ?? { replaced: was }) : m)),
      dropped,
    })
    return true
  },
  addPoint: (text) => {
    const { paragraphs, mine, dropped } = get()
    const next = text.trim()
    if (!next) return false
    commit(set, { paragraphs: [...paragraphs, next], mine: [...mine, { replaced: null }], dropped })
    return true
  },
  dropPoint: (index, was) => {
    const { paragraphs, mine, dropped } = get()
    if (paragraphs[index] !== was) return false
    // Hark's wording under an edited point stays out too.
    const replaced = mine[index]?.replaced
    commit(set, {
      paragraphs: paragraphs.filter((_, i) => i !== index),
      mine: mine.filter((_, i) => i !== index),
      dropped: replaced ? [...dropped, was, replaced] : [...dropped, was],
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
