import { computeNextTarget, useStageStore } from "@/lib/stage-sync"
import { fetchChapter } from "@/lib/chapters"
import {
  currentProgramRevision,
  isHeld,
  isOnAir,
  pickThemeForKind,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { chapterOf, itemSlides, singleVerse, useScheduleStore } from "@/stores/schedule-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { CountdownState, MediaItem, ScheduleItem, Slide, VerseRenderData } from "@/types"
import { island } from "./island"
import { getProgress, programEnded } from "./program-progress"

/**
 * What a phone sees: the snapshot Hark pushes to the backend, which filters it
 * per role. The shape is fixed by the Remote v2 contract, in snake_case.
 */

export type RemoteKind = "verse" | "song" | "hymn" | "slide" | "media" | "countdown" | "other"

export interface RemoteItem {
  kind: RemoteKind
  title: string
  text: string | null
  /** 0-based. */
  slide_index: number | null
  slide_count: number | null
  /** Only on a video on screen, so the operator phone can count its time itself. */
  video?: RemoteVideo
  /** Only on a song in Preview: its search id, "<hymnal>:<song>". */
  song_id?: string
}

/** Seconds. The phone counts on from `pos` while `playing`, so this is sent only when it jumps. */
export interface RemoteVideo {
  pos: number
  dur: number
  playing: boolean
}

export interface RemoteHeard {
  id: string
  kind: "verse" | "hymn" | "song"
  title: string
  text: string | null
}

export interface RemoteRow {
  id: string
  kind: RemoteKind
  title: string
  state: "on_screen" | "preview" | null
}

export interface RemoteSnapshot {
  service: string | null
  blanked: boolean
  on_air: boolean
  /** Hark's main screen window is closed, so the room sees nothing. */
  screen_closed: boolean
  live: RemoteItem | null
  next: RemoteItem | null
  preview: RemoteItem | null
  can_show: boolean
  /** Changes whenever Preview holds something else, so Show can tell a phone looked at the same thing. */
  preview_rev: number
  /** Changes whenever the screen changes, Blank included. A phone sends it with an unblank. */
  screen_rev: number
  heard: RemoteHeard | null
  stage_message: string | null
  schedule: { items: RemoteRow[]; index: number | null } | null
  policy: { preacher_heard: boolean; preacher_blank: boolean }
  active_theme: string | null
  live_verse: string | null
  queue_length: number
  confidence_threshold: number
  /** What came of the last few phone commands that carried an id. */
  outcomes?: RemoteOutcome[]
}

/** A phone's command by its id: ran (`why` null) or refused and why. */
export interface RemoteOutcome {
  req: string
  why: string | null
}

let outcomes: RemoteOutcome[] = []

/** How many outcomes each status carries. Enough for quick taps from several
 *  phones across a short hiccup, so none drops out before its phone hears it. */
const KEEP_OUTCOMES = 16

/** Keep what came of a phone's command, so its next status tells it. */
export function recordOutcome(req: string, why: string | null) {
  outcomes = [{ req, why }, ...outcomes.filter((o) => o.req !== req)].slice(0, KEEP_OUTCOMES)
}

/** A long passage must not bloat every push. */
const MAX_TEXT = 280

function trim(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text
}

const orNull = (text: string): string | null => (text.trim() === "" ? null : trim(text))

type BroadcastNow = ReturnType<typeof useBroadcastStore.getState>

/** The screens are dark and Blank holds something to bring back. */
export function isBlanked(b: BroadcastNow): boolean {
  return !isOnAir(b) && isHeld(b)
}

/** Preview holds something Show could put on screen. */
export function previewHolds(b: BroadcastNow): boolean {
  return b.preview !== null || b.previewMedia !== null || b.previewSlide !== null
}

interface PreviewMark {
  preview: unknown
  media: unknown
  slide: unknown
  item: string | null
  index: number | null
}

let previewMark: PreviewMark | null = null
let previewCount = 0

/**
 * A number that goes up each time Preview holds another item or another
 * slide. A phone sends the one it last saw with Show, and Hark refuses when
 * Preview has moved on since.
 */
export function previewRevision(): number {
  const b = useBroadcastStore.getState()
  const s = useScheduleStore.getState()
  const mark: PreviewMark = {
    preview: b.preview,
    media: b.previewMedia,
    slide: b.previewSlide,
    item: s.cuedItem?.id ?? null,
    index: s.cuedIndex,
  }
  const same =
    previewMark !== null &&
    previewMark.preview === mark.preview &&
    previewMark.media === mark.media &&
    previewMark.slide === mark.slide &&
    previewMark.item === mark.item &&
    previewMark.index === mark.index
  if (!same) {
    previewMark = mark
    previewCount += 1
  }
  return previewCount
}

interface Frame {
  verse: VerseRenderData | null
  media: MediaItem | null
  slide: Slide | null
  countdown: CountdownState | null
  source: string | null
}

/** What the room sees, or while Blank is on, what Blank holds. */
function onScreenFrame(b: BroadcastNow): Frame | null {
  if (isOnAir(b)) {
    return {
      verse: b.program,
      media: b.programMedia,
      slide: b.programSlide,
      countdown: b.programCountdown,
      source: b.programSource,
    }
  }
  if (isHeld(b)) {
    return {
      verse: b.preBlackProgram,
      media: b.preBlackMedia,
      slide: b.preBlackSlide,
      countdown: b.preBlackCountdown,
      source: b.preBlackSource,
    }
  }
  return null
}

const joinSegments = (segments: { text: string }[]): string => segments.map((s) => s.text).join(" ")

function slideText(slide: Slide): string {
  return slide.elements.flatMap((e) => (e.type === "text" && e.text ? [e.text] : [])).join("   ")
}

/** How many slides an item has, for "3 of 8". Single-slide items say nothing. */
function placed(
  kind: RemoteKind,
  sched: ScheduleItem | null,
  index: number,
): Pick<RemoteItem, "slide_index" | "slide_count"> {
  const none = { slide_index: null, slide_count: null }
  if (!sched || kind === "media" || kind === "countdown" || kind === "other") return none
  const count = itemSlides(sched).length
  if (count === 0 || (kind === "verse" && count < 2)) return none
  return { slide_index: index, slide_count: count }
}

/** An item as a phone shows it. `sched` is the schedule item the frame came from, if any. */
function itemOf(f: Frame, sched: ScheduleItem | null, index: number): RemoteItem | null {
  let kind: RemoteKind
  let title: string
  let text: string | null
  if (f.countdown) {
    kind = "countdown"
    title = "Countdown"
    text = orNull(f.countdown.message)
  } else if (f.slide) {
    kind = "slide"
    title = sched?.kind === "presentation" ? sched.title : "Slide"
    text = orNull(slideText(f.slide))
  } else if (f.media && !(f.verse && f.verse.segments.length > 0)) {
    kind = "media"
    title = f.media.name
    text = null
  } else if (f.verse) {
    const song = f.verse.song
    kind = song ? (song.number !== null ? "hymn" : "song") : "verse"
    title = song ? song.title : f.verse.reference
    text = orNull(joinSegments(f.verse.segments))
  } else {
    return null
  }
  return { kind, title: trim(title), text, ...placed(kind, sched, index) }
}

/** The kind a schedule item shows as. */
function kindOf(item: ScheduleItem): RemoteKind {
  switch (item.kind) {
    case "scripture":
      return "verse"
    case "song":
      return item.number !== null ? "hymn" : "song"
    case "media":
      return "media"
    case "presentation":
      return "slide"
    default:
      return "other"
  }
}

function titleOf(item: ScheduleItem): string {
  switch (item.kind) {
    case "scripture":
      return item.reference
    case "media":
      return item.media.name
    default:
      return item.title
  }
}

/**
 * What the phone's Next would put up. Next stays inside the item on screen,
 * so the next schedule row is not shown here: only the booth's Show reaches
 * it. A single verse steps on through its chapter. Until that has loaded
 * there is none, and the remote sends the status again once it has.
 */
function nextItem(): RemoteItem | null {
  const live = useScheduleStore.getState().liveItem
  const t = computeNextTarget()
  if (!live || !t || t.item.id !== live.id) return nextVerse(live)
  const kind = kindOf(t.item)
  const text = t.slide.slide ? slideText(t.slide.slide) : joinSegments(t.slide.render.segments)
  return {
    kind,
    title: trim(titleOf(t.item)),
    text: kind === "media" ? null : orNull(text),
    ...placed(kind, t.item, t.index),
  }
}

function nextVerse(item: ScheduleItem | null): RemoteItem | null {
  const verse = singleVerse(item)
  if (!verse || item?.kind !== "scripture") return null
  const chapter = chapterOf(verse)
  if (!chapter) {
    // The phone would otherwise say this is the last slide while Next reads on.
    fetchChapter(verse.translation_id, verse.book_number, verse.chapter).catch(() => {})
    return null
  }
  const at = chapter.findIndex((v) => v.verse === verse.verse)
  const after = at === -1 ? undefined : chapter[at + 1]
  if (!after) return null
  const book = /^(.*\S)\s+\d+:\d+/.exec(item.reference)?.[1] ?? after.book_name
  return {
    kind: "verse",
    title: `${book} ${after.chapter}:${after.verse}`,
    text: orNull(after.text),
    slide_index: null,
    slide_count: null,
  }
}

type HeardCard = NonNullable<ReturnType<typeof island.get>["heard"][number]>

/**
 * A heard card's id for phones. A newer lookup can replace the card under the
 * same key, say in another translation, so the id also changes with what the
 * card says. A phone's Show for the old words then finds no card.
 */
function heardId(card: HeardCard): string {
  let h = 5381
  for (const ch of `${card.title}\u0000${card.tag ?? ""}\u0000${card.text ?? ""}`) {
    h = (Math.imul(h, 33) ^ ch.charCodeAt(0)) >>> 0
  }
  return `${card.key}#${h.toString(36)}`
}

function heardCard(): RemoteHeard | null {
  const { heard, page } = island.get()
  const card = heard[page]
  if (!card) return null
  return {
    id: heardId(card),
    kind: card.kind,
    title: trim(card.title),
    text: orNull(card.text),
  }
}

/** The id of the heard card the island shows now, if any. */
export function currentHeardId(): string | null {
  const { heard, page } = island.get()
  const card = heard[page]
  return card ? heardId(card) : null
}

let sentVideo: (RemoteVideo & { at: number; ended: boolean }) | null = null

const tenths = (n: number) => Math.round(n * 10) / 10

function videoOf(media: MediaItem, onAir: boolean): RemoteVideo {
  const p = getProgress()
  // A clip that played to its end sits on its last frame, even though its
  // settings still say it plays.
  return {
    pos: tenths(p.currentTime),
    dur: tenths(p.duration),
    playing: onAir && !media.paused && !programEnded(),
  }
}

/** A phone that joins mid-clip gets the cached status, so its time is renewed this often. */
const VIDEO_REFRESH_MS = 3_000

/**
 * The live clip's time moved in a way a phone counting on its own would miss:
 * a seek, a loop, a stall, the end, or the length becoming known. Ticks that
 * run as expected say no, so a playing clip resends the status only every
 * three seconds, for phones that joined since.
 */
export function videoJumped(): boolean {
  if (!sentVideo) return false
  if (sentVideo.ended !== programEnded()) return true
  if (sentVideo.playing && performance.now() - sentVideo.at > VIDEO_REFRESH_MS) return true
  const p = getProgress()
  if (Math.abs(p.duration - sentVideo.dur) > 0.5) return true
  const ran = sentVideo.playing ? (performance.now() - sentVideo.at) / 1000 : 0
  return Math.abs(p.currentTime - (sentVideo.pos + ran)) > 1.5
}

export function snapshot(): RemoteSnapshot {
  const b = useBroadcastStore.getState()
  const s = useScheduleStore.getState()
  const settings = useSettingsStore.getState()
  const onAir = isOnAir(b)
  const blanked = isBlanked(b)

  const frame = onScreenFrame(b)
  const liveSched =
    frame && s.liveItem && frame.source?.startsWith(`${s.liveItem.id}|`) ? s.liveItem : null
  const shown = frame ? itemOf(frame, liveSched, s.liveSlideIndex) : null
  const clip =
    shown?.kind === "media" && frame?.media?.kind === "video" ? videoOf(frame.media, onAir) : null
  sentVideo = clip ? { ...clip, at: performance.now(), ended: programEnded() } : null
  const live = shown && clip ? { ...shown, video: clip } : shown
  const cuedSong = s.cuedItem?.kind === "song" ? s.cuedItem : null
  const staged = previewHolds(b)
    ? itemOf(
        {
          verse: b.preview,
          media: b.previewMedia,
          slide: b.previewSlide,
          countdown: null,
          source: null,
        },
        s.cuedItem,
        s.cuedIndex,
      )
    : null
  const preview =
    staged && cuedSong && (staged.kind === "song" || staged.kind === "hymn")
      ? { ...staged, song_id: `${cuedSong.hymnalSlug ?? "sda"}:${cuedSong.songId}` }
      : staged

  const rows: RemoteRow[] = s.items.map((item) => ({
    id: item.id,
    kind: kindOf(item),
    title: trim(titleOf(item)),
    state: frame?.source?.startsWith(`${item.id}|`)
      ? "on_screen"
      : preview && s.cuedItem?.id === item.id
        ? "preview"
        : null,
  }))
  const at = rows.findIndex((r) => r.state === "on_screen")

  const theme = pickThemeForKind(b.themes, b.scriptureThemeId, b.songThemeId, b.programKind)
  return {
    service: null,
    blanked,
    on_air: onAir,
    screen_closed: !useOutputStore.getState().outputOpen,
    live,
    // Next does nothing with nothing on screen to step from.
    next: onAir || blanked ? nextItem() : null,
    preview,
    can_show: preview !== null && !blanked,
    preview_rev: previewRevision(),
    screen_rev: currentProgramRevision(),
    heard: heardCard(),
    stage_message: orNull(useStageStore.getState().message),
    schedule: rows.length > 0 ? { items: rows, index: at === -1 ? null : at } : null,
    policy: {
      preacher_heard: settings.preacherCanShowHeard,
      preacher_blank: settings.preacherCanBlank,
    },
    active_theme: theme?.name ?? null,
    live_verse: b.program?.reference ?? null,
    queue_length: s.items.length,
    confidence_threshold: settings.confidenceThreshold,
    ...(outcomes.length > 0 && { outcomes }),
  }
}
