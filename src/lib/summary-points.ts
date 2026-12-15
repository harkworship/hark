import { likeness, words } from "@/stores/sermon-summary-store"

/** A point as the deck last held it: the store's id, the key its slides carry, and its words. */
export interface Tracked {
  id: string
  key: string
  text: string
}

/** A point that left the deck, and where its words went. */
export interface Gone {
  key: string
  reason: "merged" | "dropped"
  /** The key of the point that took its words, for a merge. */
  into: string | null
}

const SAME = 0.6

/** How much of `part`'s longer words `whole` holds, 0 to 1. */
function contained(part: string, whole: string): number {
  const x = words(part)
  if (x.size === 0) return 0
  const y = words(whole)
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / x.size
}

/**
 * Give every point its deck key. A point keeps the key of the one it was.
 * The store keeps a point's id through edits and moves, but a rewrite that
 * rewords a point gives it a new id, so a point with an id the deck has not
 * seen takes the key of the old point it is most like. Old points nothing
 * took are gone: dropped, or merged into a point that holds most of their
 * words. A key never passes to different words, so a slide id always names
 * the same point.
 */
export function followPoints(
  prev: readonly Tracked[],
  paragraphs: readonly string[],
  ids: readonly string[],
  dropped: readonly string[],
): { keys: string[]; gone: Gone[] } {
  const byId = new Map(prev.map((p) => [p.id, p]))
  const keys = paragraphs.map((_, i) => byId.get(ids[i] ?? "")?.key ?? null)
  const kept = new Set(ids)
  const free = prev.filter((p) => !kept.has(p.id))

  const pairs: { old: Tracked; at: number; score: number }[] = []
  paragraphs.forEach((text, at) => {
    if (keys[at] !== null) return
    for (const old of free) {
      const score = likeness(old.text, text)
      if (score >= SAME) pairs.push({ old, at, score })
    }
  })
  pairs.sort((a, b) => b.score - a.score)
  const taken = new Set<Tracked>()
  for (const { old, at } of pairs) {
    if (taken.has(old) || keys[at] !== null) continue
    keys[at] = old.key
    taken.add(old)
  }

  const out = keys.map((key, i) => key ?? ids[i] ?? `point-${i}`)
  const gone = free
    .filter((old) => !taken.has(old))
    .map((old): Gone => {
      if (dropped.includes(old.text)) return { key: old.key, reason: "dropped", into: null }
      let into = -1
      let best = SAME
      paragraphs.forEach((text, at) => {
        const share = contained(old.text, text)
        if (share >= best) {
          into = at
          best = share
        }
      })
      return into >= 0
        ? { key: old.key, reason: "merged", into: out[into]! }
        : { key: old.key, reason: "dropped", into: null }
    })
  return { keys: out, gone }
}

/** The point key and part number a slide id names, or null if it is not one of this deck's. */
export function slidePoint(
  presentationId: string,
  slideId: string,
): { key: string; part: number } | null {
  const prefix = `${presentationId}-`
  if (!slideId.startsWith(prefix)) return null
  const rest = slideId.slice(prefix.length)
  const split = /^(.+)-part(\d+)$/.exec(rest)
  return split ? { key: split[1]!, part: Number(split[2]) } : { key: rest, part: 1 }
}

/** The deck's points in order, and how many slides each one runs over. */
export function deckPoints(
  presentationId: string,
  slideIds: readonly string[],
): { keys: string[]; parts: Map<string, number> } {
  const keys: string[] = []
  const parts = new Map<string, number>()
  for (const id of slideIds) {
    const at = slidePoint(presentationId, id)
    if (!at) continue
    if (!parts.has(at.key)) keys.push(at.key)
    parts.set(at.key, (parts.get(at.key) ?? 0) + 1)
  }
  return { keys, parts }
}

/** "Point 3", or "Point 3 · part 1 of 2" when the point runs over more than one slide. */
export function pointLabel(
  presentationId: string,
  slideIds: readonly string[],
  slideId: string,
): string | null {
  const at = slidePoint(presentationId, slideId)
  if (!at) return null
  const { keys, parts } = deckPoints(presentationId, slideIds)
  const n = keys.indexOf(at.key)
  if (n < 0) return null
  const count = parts.get(at.key) ?? 1
  return count > 1 ? `Point ${n + 1} · part ${at.part} of ${count}` : `Point ${n + 1}`
}

export type StaleReason = "merged" | "dropped" | "older"

/** The slide on air no longer matches the deck. Point numbers count from 1. */
export interface Stale {
  slideId: string
  reason: StaleReason
  /** The point that took the words, for a merge. */
  into: number | null
  /** The point Next shows, or null when nothing comes after. */
  next: number | null
}

/** The footer line under On screen. */
export function staleNote(s: Stale): string {
  const head =
    s.reason === "merged" && s.into !== null
      ? `Merged into point ${s.into}.`
      : s.reason === "older"
        ? "Older wording."
        : "Point dropped."
  return s.next === null ? `${head} Nothing comes after it.` : `${head} Next shows point ${s.next}.`
}

/** The island pill's words for what is on air from a summary. */
export function summaryPill(point: number | null, stale: Stale | null): string {
  if (stale) {
    return `Summary · ${stale.reason === "older" ? "older wording" : stale.reason === "merged" ? "merged" : "dropped"}`
  }
  return point === null ? "Summary" : `Summary · point ${point}`
}

export function sameStale(a: Stale | null, b: Stale | null): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.slideId === b.slideId &&
      a.reason === b.reason &&
      a.into === b.into &&
      a.next === b.next)
  )
}

/** How a schedule row says its summary deck stands. */
export type RowState = "updating" | "problem" | "plain"

const plural = (n: number) => `${n} ${n === 1 ? "point" : "points"}`

/**
 * The second line of a summary deck's schedule row. An earlier sermon's deck
 * puts its start first: the time when it began today, else the date.
 */
export function deckMeta(o: {
  points: number
  state: RowState
  startedAt: number | null
  earlier: boolean
  now: number
  locale?: string
}): { text: string; dot: "glacier" | "amber" | null } {
  let when = ""
  if (o.earlier && o.startedAt !== null) {
    const at = new Date(o.startedAt)
    const today = new Date(o.now)
    when = (
      at.toDateString() === today.toDateString()
        ? at.toLocaleTimeString(o.locale, { hour: "numeric", minute: "2-digit" })
        : at.toLocaleDateString(o.locale, { day: "numeric", month: "short" })
    ).concat(" · ")
  }
  const count = `${when}${plural(o.points)}`
  if (o.state === "updating") return { text: `${count} · Updating`, dot: "glacier" }
  if (o.state === "problem") return { text: `${count} · Not updating`, dot: "amber" }
  return { text: count, dot: null }
}

/** "Updated 40 s ago", "Updated 3 min ago". */
export function updatedAgo(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return `Updated ${s} s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `Updated ${m} min ago`
  return `Updated ${Math.floor(m / 60)} h ago`
}
