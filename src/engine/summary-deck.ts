import { create } from "zustand"
import { visibleSlides } from "@/lib/presentation-migrate"
import { stageResolution } from "@/lib/screen-geometry"
import {
  deckPoints,
  followPoints,
  sameStale,
  summaryPill,
  pointLabel,
  slidePoint,
  type Gone,
  type Stale,
  type Tracked,
} from "@/lib/summary-points"
import { sameValue } from "@/lib/same-value"
import { summaryToPresentation } from "@/lib/summary-presentation"
import { pickSummaryTheme } from "@/lib/summary-theme"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  itemSlides,
  liveStepTarget,
  previewHasSlide,
  programShows,
  scheduleActions,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useSermonSummaryStore, type Points } from "@/stores/sermon-summary-store"
import type { Slide } from "@/types"
import { notify } from "./notify"

/** A summary deck this session has put in the schedule. Memory only: a saved schedule opens it as a plain deck. */
interface DeckInfo {
  startedAt: number | null
  points: number
  /** The sermon title the slides carry. */
  title: string
  /** The look the operator picked for this deck, or null to follow Settings. */
  themeId: string | null
}

interface SummaryDeckState {
  decks: Record<string, DeckInfo>
  /** The slide Preview holds with new wording, until it is shown or Preview moves. */
  newWording: string | null
  /** What is on air from a summary deck when the deck no longer matches it. */
  stale: Stale | null
}

export const useSummaryDeck = create<SummaryDeckState>(() => ({
  decks: {},
  newWording: null,
  stale: null,
}))

/** What each deck's points looked like at its last update, to follow them through a rewrite. */
const tracked = new Map<string, Tracked[]>()

/** Points that left a deck, by id, so an Undo that brings one back gives it its slide id again. */
const retired = new Map<string, Map<string, Tracked>>()

/** Slides that left a deck while on air or in Preview, and why. Cleared with the deck. */
const lost = new Map<string, { reason: "merged" | "dropped"; into: string | null }>()

/**
 * The words of a point's slide. Only the point box counts when the theme has
 * one, so a new title or number alone doesn't call the wording older.
 */
const textOf = (slide: Slide | null | undefined): string => {
  const all = (slide?.elements ?? []).filter((e) => e.type === "text")
  const points = all.filter((e) => e.role === "summaryPoint")
  return (points.length > 0 ? points : all).map((e) => e.text).join("\n")
}

/** Words with the cut-off ellipsis and line breaks of a split slide taken out, to compare with the point. */
const wordsOf = (text: string): string => text.replace(/…/g, " ").replace(/\s+/g, " ").trim()

const rowOf = (presentationId: string) =>
  useScheduleStore
    .getState()
    .items.find((i) => i.kind === "presentation" && i.presentationId === presentationId)

const libraryDeck = (presentationId: string) =>
  usePresentationStore.getState().items.find((p) => p.id === presentationId)

/** Whether a deck is a summary this session put in the schedule. */
export function isSummaryDeck(presentationId: string): boolean {
  return presentationId in useSummaryDeck.getState().decks
}

/** The slide-id key of each point of a deck, in order. */
export function deckKeys(presentationId: string): string[] {
  return (tracked.get(presentationId) ?? []).map((t) => t.key)
}

/** The summary deck a slide belongs to, or null. */
export function summaryDeckOf(slideId: string | null | undefined): string | null {
  if (!slideId) return null
  return (
    Object.keys(useSummaryDeck.getState().decks).find((id) => slideId.startsWith(`${id}-`)) ?? null
  )
}

/** "Point 3 · part 1 of 2" for a slide of a summary deck, else null. For the operator's side only. */
export function summaryLabel(slideId: string | null | undefined): string | null {
  if (!slideId) return null
  for (const id of Object.keys(useSummaryDeck.getState().decks)) {
    if (!slideId.startsWith(`${id}-`)) continue
    const ids = visibleSlides(libraryDeck(id)?.slides ?? []).map((s) => s.id)
    return pointLabel(id, ids, slideId)
  }
  return null
}

/** What the island's On air pill says about a summary slide on air, or null for any other slide. */
export function summaryPillFor(slideId: string, stale: Stale | null): string | null {
  for (const id of Object.keys(useSummaryDeck.getState().decks)) {
    const at = slidePoint(id, slideId)
    if (!at) continue
    const slideIds = visibleSlides(libraryDeck(id)?.slides ?? []).map((s) => s.id)
    const n = deckPoints(id, slideIds).keys.indexOf(at.key)
    return summaryPill(n >= 0 ? n + 1 : null, stale?.slideId === slideId ? stale : null)
  }
  return null
}

/** The summary theme a deck is drawn with: its own pick, else Settings, else Notes. */
function deckTheme(themeId: string | null) {
  const { themes } = usePresentationStore.getState()
  return pickSummaryTheme(themes, themeId, useSettingsStore.getState().summaryThemeId)
}

/** The theme id each summary deck still in the schedule is drawn with now. */
const themesInUse = (): string[] => [
  ...new Set(
    Object.entries(useSummaryDeck.getState().decks).flatMap(([id, d]) =>
      rowOf(id) ? (deckTheme(d.themeId)?.id ?? []) : [],
    ),
  ),
]

const markInUse = () => usePresentationStore.getState().setInUseThemeIds(themesInUse())

function buildDeck(
  presentationId: string,
  points: Points,
  title: string,
  keys: string[],
  themeId: string | null,
) {
  const master = structuredClone(deckTheme(themeId)!.master)
  const target = stageResolution(useOutputStore.getState().monitor?.size)
  return summaryToPresentation(
    presentationId,
    points.paragraphs,
    keys,
    master,
    Date.now(),
    new Date().toLocaleDateString(),
    title,
    { w: target.width, h: target.height },
  )
}

const sameSlides = (a: Slide[], b: Slide[]) =>
  a.length === b.length && a.every((s, i) => s.id === b[i]!.id && sameValue(s, b[i]))

/**
 * Put the summary's current points in its deck. A deck the operator removed
 * from the schedule is left alone, so it stays detached. The library deck is
 * saved once, and the schedule row, the live and cued copies and Preview
 * follow it through the deck follow: one store update and one Preview redraw.
 * On screen is never touched. A slide that left the deck stays on air, and
 * `refreshStale` says so.
 */
export function syncSummaryDeck(
  presentationId: string,
  points: Points,
  title: string,
  startedAt: number | null,
): void {
  const row = rowOf(presentationId)
  if (!row || points.paragraphs.length === 0) return

  const before = libraryDeck(presentationId)
  const oldSlides = before ? visibleSlides(before.slides) : []
  const prev = tracked.get(presentationId) ?? []
  const back = retired.get(presentationId)
  const { keys, gone } = followPoints(
    back ? [...prev, ...points.ids.flatMap((id) => back.get(id) ?? [])] : prev,
    points.paragraphs,
    points.ids,
    points.dropped,
  )
  const left = new Set(points.ids)
  const shelf = back ?? new Map<string, Tracked>()
  for (const old of prev) if (!left.has(old.id)) shelf.set(old.id, old)
  for (const id of left) shelf.delete(id)
  retired.set(presentationId, shelf)
  const next: Tracked[] = points.paragraphs.map((text, i) => ({
    id: points.ids[i] ?? keys[i]!,
    key: keys[i]!,
    text,
  }))
  tracked.set(presentationId, next)

  const info = useSummaryDeck.getState().decks[presentationId]
  const deck = buildDeck(presentationId, points, title, keys, info?.themeId ?? null)
  const slides = visibleSlides(deck.slides)
  const unchanged =
    before &&
    before.title === deck.title &&
    sameValue(before.master, deck.master) &&
    sameSlides(oldSlides, slides)
  useSummaryDeck.setState((s) => {
    const at = s.decks[presentationId]
    return at?.points === points.paragraphs.length &&
      at.startedAt === startedAt &&
      at.title === title
      ? s
      : {
          decks: {
            ...s.decks,
            [presentationId]: {
              startedAt,
              points: points.paragraphs.length,
              title,
              themeId: at?.themeId ?? null,
            },
          },
        }
  })
  markInUse()
  if (unchanged) return

  recordLost(presentationId, oldSlides, gone)
  const held = heldPreview(presentationId)
  const oldKeys = deckPoints(
    presentationId,
    oldSlides.map((s) => s.id),
  ).keys

  usePresentationStore.getState().upsert(deck)
  // The deck follow copies the new slides into the row and the cued and live
  // copies. Without it running, do that here.
  const fresh = rowOf(presentationId)
  if (fresh?.kind === "presentation" && !sameSlides(fresh.slides, slides)) {
    useScheduleStore
      .getState()
      .updatePresentationItem(presentationId, slides, deck.title, false, deck.size)
  }

  if (held) followPreview(presentationId, row.id, held, oldKeys, slides)
  refreshStale()
}

function recordLost(presentationId: string, oldSlides: Slide[], gone: Gone[]) {
  for (const g of gone) {
    for (const slide of oldSlides) {
      if (slidePoint(presentationId, slide.id)?.key === g.key) {
        lost.set(slide.id, { reason: g.reason, into: g.into })
      }
    }
  }
}

interface Held {
  id: string
  key: string
  part: number
  parts: number
  text: string
}

/** The summary slide Preview holds, when the cued item is this deck. */
function heldPreview(presentationId: string): Held | null {
  const { cuedItem } = useScheduleStore.getState()
  const slide = useBroadcastStore.getState().previewSlide
  if (cuedItem?.kind !== "presentation" || cuedItem.presentationId !== presentationId || !slide) {
    return null
  }
  const at = slidePoint(presentationId, slide.id)
  if (!at) return null
  const ids = visibleSlides(libraryDeck(presentationId)?.slides ?? []).map((s) => s.id)
  const parts = deckPoints(presentationId, ids).parts.get(at.key) ?? 1
  return { id: slide.id, key: at.key, part: at.part, parts, text: textOf(slide) }
}

/**
 * Preview holds a point of this deck: it follows the point by its key with
 * the new wording and says so. A point that is gone sends it to the next one
 * left, and a point that now runs over a different number of slides sends it
 * back to part 1.
 */
function followPreview(
  presentationId: string,
  rowId: string,
  held: Held,
  oldKeys: string[],
  slides: Slide[],
) {
  const { keys, parts } = deckPoints(
    presentationId,
    slides.map((s) => s.id),
  )
  const first = (key: string) =>
    slides.findIndex((s) => slidePoint(presentationId, s.id)?.key === key)
  let target = -1
  if (!keys.includes(held.key)) {
    const from = oldKeys.indexOf(held.key)
    const after = oldKeys.slice(from + 1).find((k) => keys.includes(k))
    const key = after ?? keys[keys.length - 1]
    target = key === undefined ? -1 : first(key)
  } else if (parts.get(held.key) !== held.parts && held.part > 1) {
    target = first(held.key)
  }
  if (target >= 0) {
    scheduleActions.selectItem(rowId, target)
    useSummaryDeck.setState({ newWording: null })
    return
  }
  const shown = useBroadcastStore.getState().previewSlide
  if (shown?.id === held.id && textOf(shown) !== held.text) {
    useSummaryDeck.setState({ newWording: held.id })
  }
}

/** Where Preview should go to hold what Next would show, or 0 when nothing of the deck is on air. */
function nextTarget(presentationId: string): number | null {
  const row = rowOf(presentationId)
  if (row?.kind !== "presentation") return null
  const slides = itemSlides(row)
  if (slides.length === 0) return null
  const st = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  const live = st.liveItem
  const onAir =
    live?.kind === "presentation" &&
    live.presentationId === presentationId &&
    programShows(bs, live, st.liveSlideIndex, st.liveGap ? st.liveSlideId : null)
  if (!onAir) return 0
  return Math.max(0, Math.min(liveStepTarget(slides, 1), slides.length - 1))
}

/**
 * What is on air from a summary deck, when it no longer matches the deck: the
 * point was merged or dropped, or the operator or a rewrite changed its words.
 * Nothing on screen changes. Only the footer and the island say so.
 */
export function refreshStale(): void {
  const { decks } = useSummaryDeck.getState()
  let stale: Stale | null = null
  const st = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  const live = st.liveItem
  const onAir = bs.programSlide
  if (
    onAir &&
    live?.kind === "presentation" &&
    live.presentationId in decks &&
    programShows(bs, live, st.liveSlideIndex, st.liveGap ? st.liveSlideId : null)
  ) {
    stale = staleOf(live.presentationId, onAir)
  }
  if (!sameStale(useSummaryDeck.getState().stale, stale)) useSummaryDeck.setState({ stale })
}

function staleOf(presentationId: string, onAir: Slide): Stale | null {
  const slides = visibleSlides(libraryDeck(presentationId)?.slides ?? [])
  const { keys } = deckPoints(
    presentationId,
    slides.map((s) => s.id),
  )
  const now = slides.find((s) => s.id === onAir.id)
  const at = slidePoint(presentationId, onAir.id)
  const point =
    at && keys.includes(at.key)
      ? tracked.get(presentationId)?.find((t) => t.key === at.key)
      : undefined
  let reason: Stale["reason"]
  let into: number | null = null
  if (point) {
    // A theme can split or join a point's slides, so judge the words on air
    // against the whole point, not the one slide with the same id.
    if (wordsOf(point.text).includes(wordsOf(textOf(onAir)))) return null
    reason = "older"
  } else if (now) {
    if (textOf(now) === textOf(onAir)) return null
    reason = "older"
  } else {
    const gone = lost.get(onAir.id)
    const at = gone?.into ? keys.indexOf(gone.into) : -1
    reason = gone?.reason === "merged" && at >= 0 ? "merged" : "dropped"
    into = reason === "merged" ? at + 1 : null
  }
  const row = rowOf(presentationId)
  const all = row ? itemSlides(row) : []
  const step = liveStepTarget(all, 1)
  const key = all[step]?.slide ? slidePoint(presentationId, all[step]!.slide!.id)?.key : undefined
  const next = key === undefined ? -1 : keys.indexOf(key)
  return { slideId: onAir.id, reason, into, next: next >= 0 ? next + 1 : null }
}

/** Add the summary to the schedule, at the top, as a deck of every point. Preview is not touched. */
function add(): boolean {
  const s = useSermonSummaryStore.getState()
  if (s.paragraphs.length === 0) {
    notify.info("No summary yet")
    return false
  }
  if (rowOf(s.presentationId)) return true
  const keys = s.ids.slice()
  tracked.set(
    s.presentationId,
    s.paragraphs.map((text, i) => ({ id: s.ids[i]!, key: keys[i]!, text })),
  )
  const deck = buildDeck(s.presentationId, s, s.title, keys, null)
  usePresentationStore.getState().upsert(deck)
  useScheduleStore.getState().addPresentation(deck, { at: 0 })
  useSummaryDeck.setState((d) => ({
    decks: {
      ...d.decks,
      [s.presentationId]: {
        startedAt: s.startedAt,
        points: s.paragraphs.length,
        title: s.title,
        themeId: null,
      },
    },
  }))
  markInUse()
  return true
}

/**
 * Draw a deck again with its current theme. The points are the deck's own, so
 * only the look changes. It goes through the same path as new wording: the
 * library deck is saved once, the row, Preview and every point not on air
 * follow, and what is on air keeps its look until the next Show.
 */
function restyle(presentationId: string): void {
  const info = useSummaryDeck.getState().decks[presentationId]
  const now = tracked.get(presentationId)
  if (!info || !now) return
  const sermon = useSermonSummaryStore.getState()
  const points: Points =
    sermon.presentationId === presentationId && sermon.paragraphs.length === now.length
      ? sermon
      : {
          paragraphs: now.map((t) => t.text),
          mine: now.map(() => null),
          ids: now.map((t) => t.id),
          dropped: [],
        }
  syncSummaryDeck(presentationId, points, info.title, info.startedAt)
}

const restyleAll = () => {
  for (const id of Object.keys(useSummaryDeck.getState().decks)) restyle(id)
  markInUse()
}

/** The look a summary deck has now: its own pick, else Settings, else Notes. */
export function deckThemeId(presentationId: string | null | undefined): string | null {
  const info = presentationId ? useSummaryDeck.getState().decks[presentationId] : undefined
  return deckTheme(info?.themeId ?? null)?.id ?? null
}

/** Pick a look for one deck. Nothing reaches the room: the next point shown uses it. */
function setDeckTheme(presentationId: string, themeId: string | null): void {
  const info = useSummaryDeck.getState().decks[presentationId]
  if (!info) return
  useSummaryDeck.setState((s) => ({
    decks: { ...s.decks, [presentationId]: { ...info, themeId } },
  }))
  restyle(presentationId)
  markInUse()
}

/**
 * Cue the slide Next would show into Preview: the point after the one on air,
 * or point 1 when nothing of the deck is on air. A Preview that already holds
 * it is left alone. Nothing airs.
 */
function cueDeck(presentationId: string): void {
  const row = rowOf(presentationId)
  const index = nextTarget(presentationId)
  if (row?.kind !== "presentation" || index === null) return
  const st = useScheduleStore.getState()
  const slide = itemSlides(row)[index]
  if (
    st.cuedItem?.kind === "presentation" &&
    st.cuedItem.presentationId === presentationId &&
    st.cuedIndex === index &&
    previewHasSlide(useBroadcastStore.getState(), slide)
  ) {
    return
  }
  scheduleActions.selectItem(row.id, index)
  useSummaryDeck.setState({ newWording: null })
}

export const summaryDeck = {
  add,
  /** Cue the current summary's deck. */
  cue: () => cueDeck(useSermonSummaryStore.getState().presentationId),
  /** Pick a look for one deck, or null to follow Settings. Redraws Preview and the points not on air. */
  setTheme(presentationId: string, themeId: string | null): void {
    setDeckTheme(presentationId, themeId)
    const name = deckTheme(themeId)?.name
    if (name) notify.info(`Now using ${name}. The next point you show uses it.`)
  },
  /** A built-in look was saved as a copy: a deck that used the built-in moves to the copy. */
  themeCopied(builtinId: string, copyId: string): void {
    let moved = false
    for (const [id, info] of Object.entries(useSummaryDeck.getState().decks)) {
      if (deckTheme(info.themeId)?.id !== builtinId) continue
      setDeckTheme(id, copyId)
      moved ||= rowOf(id) !== undefined
    }
    // Saving from the Themes library changes today's look too, so say so the same way a pick does.
    const name = deckTheme(copyId)?.name
    if (moved && name) notify.info(`Now using ${name}. The next point you show uses it.`)
  },
  /** Cue a summary deck by its presentation id, as a click on its schedule row does. */
  cueDeck,
  /** Put the points the operator dropped back. */
  bringBack(): void {
    const n = useSermonSummaryStore.getState().bringBackDropped()
    if (n > 0) notify.info(n === 1 ? "1 point brought back" : `${n} points brought back`)
  },
}

/**
 * Keep summary decks in step with their summary. A rewrite, an edit, a drop
 * or an Undo changes the points once, and the deck follows once. The last
 * rewrite after End lands the same way.
 */
export function startSummaryDeck(): () => void {
  const unSummary = useSermonSummaryStore.subscribe((s, prev) => {
    if (s.presentationId !== prev.presentationId) return
    if (s.paragraphs === prev.paragraphs && s.ids === prev.ids && s.title === prev.title) return
    syncSummaryDeck(s.presentationId, s, s.title, s.startedAt)
  })
  const unThemes = usePresentationStore.subscribe((s, prev) => {
    if (s.themes === prev.themes || Object.keys(useSummaryDeck.getState().decks).length === 0) {
      return
    }
    restyleAll()
  })
  const unSettings = useSettingsStore.subscribe((s, prev) => {
    if (s.summaryThemeId === prev.summaryThemeId) return
    if (Object.keys(useSummaryDeck.getState().decks).length === 0) return
    restyleAll()
  })
  const unBroadcast = useBroadcastStore.subscribe((s, prev) => {
    if (Object.keys(useSummaryDeck.getState().decks).length === 0) return
    const wording = useSummaryDeck.getState().newWording
    if (
      wording !== null &&
      (s.previewSlide?.id !== wording ||
        (s.programSlide?.id === wording && s.programSlide !== prev.programSlide))
    ) {
      useSummaryDeck.setState({ newWording: null })
    }
    if (s.programSlide !== prev.programSlide || s.programSource !== prev.programSource) {
      refreshStale()
    }
  })
  const unSchedule = useScheduleStore.subscribe((s, prev) => {
    if (Object.keys(useSummaryDeck.getState().decks).length === 0) return
    if (s.liveItem !== prev.liveItem || s.liveGap !== prev.liveGap) refreshStale()
    if (s.items !== prev.items) markInUse()
  })
  return () => {
    unSummary()
    unThemes()
    unSettings()
    unBroadcast()
    unSchedule()
    tracked.clear()
    retired.clear()
    lost.clear()
    useSummaryDeck.setState({ decks: {}, newWording: null, stale: null })
    usePresentationStore.getState().setInUseThemeIds([])
  }
}
