import { create } from "zustand"

/**
 * The transcript segments that make up the current sermon: from its first,
 * leaving out the ranges heard while Sermon was off.
 */
export function sermonPart<T>(
  segments: readonly T[],
  first: number,
  skipped: readonly (readonly [number, number])[],
): T[] {
  const part: T[] = []
  for (let i = first; i < segments.length; i++) {
    if (!skipped.some(([from, to]) => i >= from && i < to)) part.push(segments[i]!)
  }
  return part
}

/** The most transcript a rewrite sends. The summary so far carries what came before. */
export const MAX_TRANSCRIPT_CHARS = 24_000

/**
 * The last `max` characters of the transcript, starting at a word. A long
 * service would otherwise grow every request until it ran into the timeout.
 */
export function capTranscript(text: string, max = MAX_TRANSCRIPT_CHARS): string {
  if (text.length <= max) return text
  const tail = text.slice(text.length - max)
  // The cut may fall inside a word. A cut right before one is already clean.
  if (/\s/.test(text[text.length - max - 1] ?? "") || /^\s/.test(tail)) return tail.trimStart()
  const space = tail.search(/\s/)
  return space < 0 ? tail : tail.slice(space).trimStart()
}

/**
 * Why Hark Cloud can't write summaries right now, from its last answer: the
 * free hour or the church's minutes are used up, or nothing answered at all.
 */
export interface CloudProblem {
  kind: "free_hour_used" | "allowance_used" | "offline"
  message: string
  /** When the minutes come back, as the server wrote it (ISO 8601). */
  resets_at: string | null
}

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
  /**
   * Each point's id, lined up with `paragraphs`. It stays with the point
   * through edits, drops and rewrites, so its slide keeps its id when the
   * summary is presented again.
   */
  ids: string[]
  /** A short title for the sermon, from Hark Cloud. "" until the first rewrite lands. */
  title: string
  /**
   * One id for this sermon, sent with every rewrite so Hark Cloud counts its
   * minutes once and applies its per-sermon limit. New for each sermon.
   */
  sermonId: string
  /**
   * Hark Cloud stopped updating this sermon's summary because it reached the
   * limit for one sermon. The points stay as they were. Cleared by a new sermon.
   */
  capped: boolean
  /** Why Hark Cloud last turned a rewrite down, until one works or a new sermon starts. */
  cloudProblem: CloudProblem | null
  /** Epoch ms of the first busy reply in the current run of them, null when the last wasn't busy. */
  busySince: number | null
  /** Epoch ms of the last successful refresh; null before the first. */
  lastUpdatedAt: number | null
  /** Final-transcript word count at the last successful refresh. */
  wordCountAtLastRun: number
  errorMessage: string | null
  /** Epoch ms of the last failed rewrite, null since a success or a new sermon. */
  failedAt: number | null
  /**
   * Stable deck id for "Present". New for each sermon, so re-presenting
   * updates this sermon's schedule item and a later sermon gets its own deck.
   */
  presentationId: string
  /** Bumped by reset(), so a reply asked for before a new transcription can be told apart. */
  generation: number
  /** Bumped by every edit the operator makes, so a reply asked for before it does not undo it. */
  revision: number
  /** The first transcript segment of this sermon. The ones before it belong to an earlier one. */
  firstSegment: number
  /**
   * Segment ranges, from and to (not included), heard while Sermon was off
   * between a stop and the same sermon carrying on. They are not part of it.
   */
  skipped: readonly (readonly [number, number])[]
  /**
   * Words heard by this sermon's stop, until it carries on or a new one
   * starts. The piece counts these, not words heard since, such as late words
   * from a mic stop or the announcements after Sermon off, as its rewrites
   * take in only these. Null while the sermon is open.
   */
  wordsAtStop: number | null
  /** Epoch ms when this sermon began, null before the first. Saved with the draft. */
  startedAt: number | null
  /**
   * The points as last written to a file, joined. While they match, there is
   * no draft worth keeping on disk. Null until a save.
   */
  savedText: string | null
  /** Rewrites that failed in a row, for the back-off. Zero after one works or a new sermon. */
  failures: number
  /**
   * Summaries of sermons that ended and were not saved or dismissed, newest
   * last. They stay until the operator saves or dismisses them.
   */
  earlier: EarlierSummary[]
  /** The point being edited, held here so it survives the piece unmounting on a desk switch. */
  editing: Editing | null
  /** What was typed in the editor. Not subscribed to, so a keystroke renders nothing. */
  editorText: string | null

  setEnabled: (enabled: boolean) => void
  setStatus: (status: SummaryStatus) => void
  applyResult: (
    text: string,
    paragraphs: string[],
    wordCount: number,
    now: number,
    title?: string,
  ) => void
  setError: (message: string, now?: number) => void
  setCapped: (capped: boolean) => void
  setCloudProblem: (problem: CloudProblem | null) => void
  /** Note a busy reply: starts the run if none is on, keeps its start otherwise. */
  noteBusy: (now: number) => void
  /** Hark Cloud answered, so no problem and no busy run stands. */
  clearCloudProblems: () => void
  /** Start a new sermon, whose transcript begins at segment `firstSegment`. */
  reset: (firstSegment?: number) => void
  /** Leave segments `from` up to `to` out of this sermon. */
  skip: (from: number, to: number) => void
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
   * Put the points the operator dropped back at the end, as their own, and
   * forget the drops. Returns how many came back.
   */
  bringBackDropped: () => number
  /**
   * Undo: put back the points from before an edit, if nothing has changed
   * them since. `after` is the `paragraphs` array the edit left.
   */
  restorePoints: (before: Points, after: string[]) => boolean
  /** Note that the current points were written to a file. */
  markSaved: (generation: number, text: string) => void
  addEarlier: (summary: EarlierSummary) => void
  updateEarlier: (id: string, patch: Partial<Omit<EarlierSummary, "id">>) => void
  removeEarlier: (id: string) => void
  setEditing: (editing: Editing | null) => void
  setEditorText: (text: string | null) => void
}

/** The point being edited. `was` is its text when editing began, so a rewrite can be caught. */
export interface Editing {
  /** The point's key, so its row follows it when a rewrite adds a point above. */
  key: string
  was: string
  /** The summary it belongs to. A new sermon's summary never takes it. */
  generation: number
  /** The operator pressed Save after a rewrite reworded the point, so the next Save replaces it. */
  moved: boolean
  /** What they typed, when a rewrite moved the point to another row. */
  draft?: string
}

/** The points of a sermon that ended, kept until they are saved or dismissed. */
export interface EarlierSummary extends Points {
  id: string
  /** The sermon's generation while this session still has its transcript, else null. */
  generation: number | null
  /** Epoch ms when the sermon began. */
  startedAt: number
  /** The sermon's title, "" when it had none. */
  title: string
  /** Words heard by the last rewrite. */
  words: number
  /** The points miss the end of the sermon, so a file of them says it is a draft. */
  draft: boolean
}

/** A point in the operator's wording. */
export interface Mine {
  /** Hark's wording this point took the place of, or null for a point they added. */
  replaced: string | null
}

/** The points, which of them are the operator's, what they dropped and their ids, as one snapshot. */
export interface Points {
  paragraphs: string[]
  mine: (Mine | null)[]
  dropped: string[]
  ids: string[]
}

const newId = () => crypto.randomUUID()

/** The summary text the model gets back as its prior summary, rebuilt from the points. */
function joined(paragraphs: string[]): string {
  return paragraphs.join("\n\n")
}

/** The words of a point, lower case. */
function wordsOf(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/\u2019/g, "'")
      .match(/[\p{L}\p{N}']+/gu) ?? []
  )
}

/** The words of a point that carry its meaning. */
export function words(text: string): Set<string> {
  const all = wordsOf(text)
  const long = all.filter((w) => w.length > 3)
  return new Set(long.length > 0 ? long : all)
}

/** How much of two points' longer words they share, 0 to 1. */
export function likeness(a: string, b: string): number {
  const x = words(a)
  const y = words(b)
  if (x.size === 0 || y.size === 0) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return (2 * shared) / (x.size + y.size)
}

/**
 * The point that is `text`, or failing that the one most like it: most of
 * their longer words shared. Its index, or -1 if none is. Two points about
 * different people can share most of their words, so this only finds where
 * a point went. Nothing is replaced or dropped on a likeness alone.
 */
export function closestPoint(text: string, paragraphs: string[]): number {
  const exact = paragraphs.indexOf(text)
  if (exact >= 0) return exact
  let at = -1
  let best = 0.6
  paragraphs.forEach((p, i) => {
    const l = likeness(text, p)
    if (l >= best) {
      at = i
      best = l
    }
  })
  return at
}

/** The same words in the same order. Case, punctuation and spacing do not count. */
function sameWording(a: string, b: string): boolean {
  const x = wordsOf(a).join(" ")
  return x !== "" && x === wordsOf(b).join(" ")
}

/**
 * Lay a rewrite over the points, keeping the operator's wording. The model is
 * asked to keep their points word for word and leave out the ones they
 * dropped, so a point in the rewrite with the wording of one of theirs, or
 * the wording they replaced, takes their wording. Points they dropped stay
 * out. A point only worded like one of theirs stays as the model wrote it,
 * since it may be a different point. Their points the rewrite left out go
 * back at their old place, in front of whatever is there now, so their words
 * are never lost and no new point is overwritten.
 *
 * Their points keep their ids. A point of Hark's keeps the id of the old
 * point of Hark's with the same words, so a point that only moved keeps its
 * slide. Words that are new, or that more than one point shares, take a new
 * id. An id never passes to different words, so a point on air never changes
 * under the room.
 */
export function keepMine(rewrite: string[], old: Points): Points {
  const theirs = old.paragraphs.flatMap((text, at) => {
    const mark = old.mine[at]
    return mark ? [{ text, mark, at, id: old.ids[at]! }] : []
  })
  const isTheirs = (p: string, t: (typeof theirs)[number]) =>
    sameWording(p, t.text) || (t.mark.replaced !== null && sameWording(p, t.mark.replaced))
  const placed = new Set<(typeof theirs)[number]>()
  const paragraphs: string[] = []
  const mine: (Mine | null)[] = []
  const ids: (string | null)[] = []
  for (const p of rewrite) {
    const own = theirs.find((t) => !placed.has(t) && isTheirs(p, t))
    if (own) {
      placed.add(own)
      paragraphs.push(own.text)
      mine.push(own.mark)
      ids.push(own.id)
    } else if (
      // A second copy of their point, or of the wording it replaced, stays out.
      !theirs.some((t) => isTheirs(p, t)) &&
      !old.dropped.some((d) => sameWording(p, d))
    ) {
      paragraphs.push(p)
      mine.push(null)
      ids.push(null)
    }
  }
  for (const t of theirs) {
    if (placed.has(t)) continue
    const at = Math.min(t.at, paragraphs.length)
    paragraphs.splice(at, 0, t.text)
    mine.splice(at, 0, t.mark)
    ids.splice(at, 0, t.id)
  }
  const tally = (texts: string[], skip: (Mine | null)[]) => {
    const n = new Map<string, number>()
    texts.forEach((t, i) => skip[i] || n.set(t.trim(), (n.get(t.trim()) ?? 0) + 1))
    return n
  }
  const before = tally(old.paragraphs, old.mine)
  const after = tally(paragraphs, mine)
  const idOf = new Map<string, string>()
  old.paragraphs.forEach((t, i) => old.mine[i] || idOf.set(t.trim(), old.ids[i]!))
  const placedIds = ids.map((id, i) => {
    if (id !== null) return id
    const t = paragraphs[i]!.trim()
    return before.get(t) === 1 && after.get(t) === 1 ? idOf.get(t)! : newId()
  })
  return { paragraphs, mine, dropped: old.dropped, ids: placedIds }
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
  ids: [],
  title: "",
  sermonId: crypto.randomUUID(),
  capped: false,
  cloudProblem: null,
  busySince: null,
  lastUpdatedAt: null,
  wordCountAtLastRun: 0,
  errorMessage: null,
  failedAt: null,
  presentationId: initialPresentationId,
  generation: 0,
  revision: 0,
  firstSegment: 0,
  skipped: [],
  wordsAtStop: null,
  startedAt: null,
  savedText: null,
  failures: 0,
  earlier: [],
  editing: null,
  editorText: null,

  setEnabled: (enabled) => set({ enabled }),
  setStatus: (status) => set({ status }),
  applyResult: (text, rewrite, wordCountAtLastRun, lastUpdatedAt, title) => {
    const old = get()
    const points = keepMine(rewrite, old)
    const asWritten =
      points.paragraphs.length === rewrite.length &&
      points.paragraphs.every((p, i) => p === rewrite[i])
    // A rewrite that changes nothing keeps the points as they are, so an
    // Undo waiting on them still works.
    const same =
      points.paragraphs.length === old.paragraphs.length &&
      points.paragraphs.every((p, i) => p === old.paragraphs[i] && points.mine[i] === old.mine[i])
    set({
      ...(same ? {} : points),
      ...(title === undefined ? {} : { title: title.trim() }),
      summaryText: asWritten ? text : joined(points.paragraphs),
      wordCountAtLastRun,
      lastUpdatedAt,
      status: "idle",
      errorMessage: null,
      failedAt: null,
      failures: 0,
      cloudProblem: null,
      busySince: null,
    })
  },
  setError: (errorMessage, failedAt = Date.now()) =>
    set((state) => ({ status: "error", errorMessage, failedAt, failures: state.failures + 1 })),
  setCapped: (capped) => set({ capped }),
  setCloudProblem: (cloudProblem) => set({ cloudProblem }),
  noteBusy: (now) => set((state) => ({ busySince: state.busySince ?? now })),
  clearCloudProblems: () => set({ cloudProblem: null, busySince: null }),
  reset: (firstSegment = 0) =>
    set((state) => ({
      firstSegment,
      skipped: [],
      wordsAtStop: null,
      status: "idle",
      summaryText: "",
      paragraphs: [],
      mine: [],
      dropped: [],
      ids: [],
      title: "",
      sermonId: crypto.randomUUID(),
      capped: false,
      cloudProblem: null,
      busySince: null,
      lastUpdatedAt: null,
      wordCountAtLastRun: 0,
      errorMessage: null,
      failedAt: null,
      failures: 0,
      startedAt: Date.now(),
      savedText: null,
      // Preserve enabled. Each sermon gets its own deck id.
      enabled: state.enabled,
      presentationId: crypto.randomUUID(),
      generation: state.generation + 1,
    })),
  skip: (from, to) => {
    if (to > from) set((state) => ({ skipped: [...state.skipped, [from, to] as const] }))
  },
  editPoint: (index, was, text) => {
    const { paragraphs, mine, dropped, ids } = get()
    const next = text.trim()
    if (paragraphs[index] !== was || !next) return false
    if (next === was) return true
    commit(set, {
      paragraphs: paragraphs.map((p, i) => (i === index ? next : p)),
      mine: mine.map((m, i) => (i === index ? (m ?? { replaced: was }) : m)),
      dropped,
      ids,
    })
    return true
  },
  addPoint: (text) => {
    const { paragraphs, mine, dropped, ids } = get()
    const next = text.trim()
    if (!next) return false
    commit(set, {
      paragraphs: [...paragraphs, next],
      mine: [...mine, { replaced: null }],
      dropped,
      ids: [...ids, newId()],
    })
    return true
  },
  dropPoint: (index, was) => {
    const { paragraphs, mine, dropped, ids } = get()
    if (paragraphs[index] !== was) return false
    // Hark's wording under an edited point stays out too.
    const replaced = mine[index]?.replaced
    commit(set, {
      paragraphs: paragraphs.filter((_, i) => i !== index),
      mine: mine.filter((_, i) => i !== index),
      dropped: replaced ? [...dropped, was, replaced] : [...dropped, was],
      ids: ids.filter((_, i) => i !== index),
    })
    return true
  },
  bringBackDropped: () => {
    const { paragraphs, mine, dropped, ids } = get()
    // Dropping an edited point also leaves Hark's older wording in `dropped`.
    // It comes right after the operator's own, so a likeness to the one before
    // it is the same point, and only the operator's wording comes back.
    const back = dropped.filter(
      (text, i) => !paragraphs.includes(text) && (i === 0 || likeness(dropped[i - 1]!, text) < 0.6),
    )
    if (back.length === 0 && dropped.length === 0) return 0
    commit(set, {
      paragraphs: [...paragraphs, ...back],
      mine: [...mine, ...back.map(() => ({ replaced: null }))],
      dropped: [],
      ids: [...ids, ...back.map(newId)],
    })
    return back.length
  },
  restorePoints: (before, after) => {
    if (get().paragraphs !== after) return false
    commit(set, before)
    return true
  },
  markSaved: (generation, text) => {
    if (get().generation === generation) set({ savedText: text })
  },
  addEarlier: (summary) => set((state) => ({ earlier: [...state.earlier, summary] })),
  updateEarlier: (id, patch) =>
    set((state) => ({ earlier: state.earlier.map((e) => (e.id === id ? { ...e, ...patch } : e)) })),
  removeEarlier: (id) => set((state) => ({ earlier: state.earlier.filter((e) => e.id !== id) })),
  setEditing: (editing) => set({ editing, editorText: null }),
  setEditorText: (editorText) => set({ editorText }),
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
 * How long to wait before the loop tries again by itself after `failures`
 * failed rewrites in a row: 1, 2, 4, then every 8 minutes.
 */
export function retryDelayMs(failures: number): number {
  return REFRESH_MIN_INTERVAL_MS * 2 ** Math.min(Math.max(failures, 1) - 1, 3)
}

/**
 * Should the rolling loop call the summarizer now? It is pure so the cadence
 * rules can be unit tested. At most one call is in flight, there must be enough
 * new material, and enough time must have passed since the last run. The first
 * run skips the clock and only the word count decides. After a failure it
 * backs off (see `retryDelayMs`), so a bad key or no network is not retried
 * on every poll. Try again does not wait.
 */
export function shouldRefresh(
  s: Pick<SermonSummaryState, "status" | "lastUpdatedAt" | "wordCountAtLastRun" | "failedAt"> &
    Partial<Pick<SermonSummaryState, "failures">>,
  now: number,
  finalWordCount: number,
): boolean {
  if (s.status === "updating") return false
  if (s.failedAt !== null && now - s.failedAt < retryDelayMs(s.failures ?? 1)) return false
  if (finalWordCount - s.wordCountAtLastRun < REFRESH_MIN_NEW_WORDS) return false
  if (s.lastUpdatedAt !== null && now - s.lastUpdatedAt < REFRESH_MIN_INTERVAL_MS) return false
  return true
}
