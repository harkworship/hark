/** Reads on through a chapter from a single verse. */
import type { ScheduleItem, Verse, ScriptureScheduleItem } from "@/types"
import { cachedChapter, chapterFailed, fetchChapter } from "@/lib/chapters"
import {
  currentProgramRevision,
  currentPreviewRevision,
  useBroadcastStore,
  screenTicket,
} from "@/stores/broadcast-store"
import { notify } from "@/engine/notify"
import type { VerseRenderData } from "@/types/broadcast"
import { verseItem } from "./items"
import { liveGoto, cueItem } from "./cue"
import { itemSlides } from "./slides"
import { repaginatedTarget, runsOffScreen } from "./step"
import { useScheduleStore } from "./store"

/**
 * The verse of an item that is one verse alone, or null. The Slides piece
 * opens such an item into its chapter, and stepping reads on through it.
 */
export function singleVerse(item: ScheduleItem | null): Verse | null {
  return item?.kind === "scripture" && item.verses.length === 1 ? item.verses[0]! : null
}

/** Whether two verses are the same verse with the same words. */
export function sameWords(a: Verse | null, b: Verse): boolean {
  return (
    !!a &&
    a.translation_id === b.translation_id &&
    a.book_number === b.book_number &&
    a.chapter === b.chapter &&
    a.verse === b.verse &&
    a.text === b.text
  )
}

/** The chapter a verse is in, in its translation, once it has loaded. */
export function chapterOf(verse: Verse): Verse[] | undefined {
  return cachedChapter(verse.translation_id, verse.book_number, verse.chapter)
}

/**
 * Another verse of the chapter as an item of its own, named the way `item`
 * names its book. It is not added to the schedule.
 */
export function chapterVerseItem(item: ScheduleItem, to: Verse): ScriptureScheduleItem {
  const scripture = item.kind === "scripture" ? item : null
  const named = scripture?.reference.match(/^(.*\S)\s+\d+:\d+/)?.[1]
  return {
    ...verseItem(to, `${named ?? to.book_name} ${to.chapter}:${to.verse}`),
    steppedFrom: scripture?.steppedFrom ?? item.id,
  }
}

/** The last answer of `nextChapterVerse`, so its slides are built once. */
let nextVerse: { item: ScheduleItem; chapter: Verse[]; next: ScriptureScheduleItem | null } | null =
  null

/**
 * The verse Next reads on to after a single verse's last page: the next one
 * in its chapter. Null at the chapter's end, when `item` isn't one verse, or
 * when its chapter failed to load. Undefined while the chapter loads, which
 * this asks for.
 */
export function nextChapterVerse(item: ScheduleItem): ScriptureScheduleItem | null | undefined {
  const verse = singleVerse(item)
  if (!verse) return null
  const chapter = chapterOf(verse)
  if (!chapter) {
    if (chapterFailed(verse.translation_id, verse.book_number, verse.chapter)) return null
    fetchChapter(verse.translation_id, verse.book_number, verse.chapter).catch(() => {})
    return undefined
  }
  if (nextVerse?.item === item && nextVerse.chapter === chapter) return nextVerse.next
  const at = chapter.findIndex((v) => v.verse === verse.verse)
  const after = at < 0 ? undefined : chapter[at + 1]
  const next = after ? chapterVerseItem(item, after) : null
  nextVerse = { item, chapter, next }
  return next
}

type ChapterMove = number | "first" | "last"

/**
 * Steps asked for while a chapter loads, one queue for Preview and one for
 * the screen. Down then Up before the chapter is in comes to no step at all,
 * so a correction is never lost behind the first press.
 */
type Lane = "cued" | "live"
interface Waiting {
  item: ScheduleItem
  moves: ChapterMove[]
  /** The side's counter when the first step was asked for. */
  rev: number
  /** The newest step's check. */
  still: () => boolean
}
export const waiting: Record<Lane, Waiting | null> = { cued: null, live: null }
const revOf = (lane: Lane) =>
  lane === "live" ? currentProgramRevision() : currentPreviewRevision()

/**
 * Move through the pages of `item`'s one verse and its chapter. A
 * chapter still loading is asked for, and the steps asked for meanwhile
 * happen in order once it is in, if the newest one's `still` holds. A step
 * after its side changed, as after Black and back, starts afresh. Past the
 * chapter's ends a step stays put.
 */
export function stepInChapter(
  lane: Lane,
  item: ScheduleItem,
  index: number,
  move: ChapterMove,
): void {
  const verse = singleVerse(item)
  if (!verse) return
  const bs = useBroadcastStore.getState()
  const frame = lane === "live" ? bs.program : bs.preview
  const go = lane === "live" ? liveGoto : cueItem
  // Only a step that waits takes its place in line, so one that lands at
  // once, or does nothing, never cancels a heard Show still loading.
  const still = () => (lane === "live" ? stillLive(item) : stillCued(item))
  const queued = waiting[lane]
  if (queued?.item === item && queued.rev === revOf(lane)) {
    queued.moves.push(move)
    queued.still = still()
    return
  }
  waiting[lane] = null
  const chapter = chapterOf(verse)
  if (chapter) {
    const to = chapterDestination(chapter, verse, item, index, frame, [move])
    if (to) go(to.item, to.index)
    return
  }
  if (typeof move === "number") {
    const slides = itemSlides(item)
    const target =
      repaginatedTarget(frame, slides, index, move, () => runsOffScreen(frame)) ?? index + move
    if (target >= 0 && target < slides.length) {
      go(item, target)
      return
    }
  }
  const mine: Waiting = { item, moves: [move], rev: revOf(lane), still: still() }
  waiting[lane] = mine
  fetchChapter(verse.translation_id, verse.book_number, verse.chapter).then(
    (loaded) => {
      if (waiting[lane] !== mine) return
      waiting[lane] = null
      if (!mine.still()) return
      const to = chapterDestination(loaded, verse, item, index, frame, mine.moves)
      if (to) go(to.item, to.index)
    },
    () => {
      if (waiting[lane] !== mine) return
      waiting[lane] = null
      if (!mine.still()) return
      notify.warn(`Couldn't load ${verse.book_name} ${verse.chapter}`, {
        id: "chapter-load",
        detail: `${lane === "live" ? "The screen" : "Preview"} didn't change. Try the step again.`,
      })
    },
  )
}

function chapterDestination(
  chapter: Verse[],
  verse: Verse,
  origin: ScheduleItem,
  index: number,
  frame: VerseRenderData | null,
  moves: ChapterMove[],
): { item: ScheduleItem; index: number } | undefined {
  const start = chapter.findIndex((v) => v.verse === verse.verse)
  let at = start
  let item = origin
  let page = index
  let slides = itemSlides(item)
  let changedLayout = false
  for (const move of moves) {
    if (typeof move === "number") {
      const seen = frame
      const reflowed = repaginatedTarget(frame, slides, page, move, () => runsOffScreen(seen))
      const target = reflowed ?? page + move
      if (target >= 0 && target < slides.length) {
        changedLayout ||= reflowed !== null
        frame = null
        page = target
        continue
      }
    }
    const next = move === "first" ? 0 : move === "last" ? chapter.length - 1 : at + move
    if (!chapter[next] || (typeof move === "number" && at < 0)) continue
    frame = null
    if (next !== at) {
      at = next
      item = next === start ? origin : chapterVerseItem(origin, chapter[next])
      slides = itemSlides(item)
    }
    page = move === "last" || (typeof move === "number" && move < 0) ? slides.length - 1 : 0
  }
  return item !== origin || page !== index || changedLayout ? { item, index: page } : undefined
}

/**
 * Whether `item` is still the live one and nothing has changed the screen
 * since this was asked, such as Black, Clear, another Take or a newer Show. A
 * step that waits for its chapter must not undo those.
 */
function stillLive(item: ScheduleItem): () => boolean {
  const ticket = screenTicket()
  return () => useScheduleStore.getState().liveItem === item && ticket()
}

/** Whether `item` is still the cued one and Preview has not changed since. */
function stillCued(item: ScheduleItem): () => boolean {
  const rev = currentPreviewRevision()
  return () => useScheduleStore.getState().cuedItem === item && currentPreviewRevision() === rev
}
