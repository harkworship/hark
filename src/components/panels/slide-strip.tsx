import {
  type KeyboardEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon } from "lucide-react"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PieceMore } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slideTitle } from "@/components/studio/slides/ops"
import { LiveMediaBar } from "@/components/panels/live-media-bar"
import { MediaControls } from "@/components/panels/media-controls"
import {
  useScheduleStore,
  scheduleActions,
  programHasSlide,
  previewHasSlide,
  usePreviewHolds,
  singleVerse,
  chapterOf,
} from "@/stores"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { programShowsItem } from "@/stores/schedule-store"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { summaryLabel } from "@/engine/summary-deck"
import { chapterFailed, fetchChapter, onChapterLoaded } from "@/lib/chapters"
import { formatBinding } from "@/lib/hotkeys"
import { useBindings } from "@/lib/hotkeys-live"
import { totalClickSteps } from "@/lib/element-builds"
import { slidesForItem } from "@/lib/schedule-slides"
import { useSlideFit } from "@/hooks/use-slide-fit"
import { cn } from "@/lib/utils"
import { EmptyObject } from "@/components/ui/empty-state"
import type { ActionId } from "@/lib/hotkeys"
import type { ScheduleItem, ScheduleSlide, Verse } from "@/types"

const PIECE_TITLE = "Slides"

/** Which half of the bar: what is in Preview, or what is on screen. */
type Side = "preview" | "screen"

/**
 * One row of a list. `go` is the click: on the Preview side it cues the part,
 * on the screen side it puts the part on screen. `show` cues and Takes.
 */
interface Part {
  key: string
  /** The dim column: a number, a stanza's label or a passage page's verses. */
  label: string
  words: string
  thumb?: ScheduleSlide["slide"]
  go: () => void
  show?: () => void
}

/**
 * The Slides piece: a bar of two lists. The left half is what is in Preview,
 * with the held part outlined in chalk; Enter shows it. The right half is what
 * is on screen, with the part the room sees outlined in red. A click on the
 * left cues a part, a double-click or Enter on it shows it, and a click on the
 * right puts that part on screen at once. A single verse opens into its
 * chapter, so either side can read on through it.
 *
 * When only one side has anything, its list fills the bar and the other side
 * says why it is missing in the header. An image or video has no parts: its
 * half holds the media bar instead.
 */
export function SlideStrip() {
  const preview = usePreviewSide()
  const screen = useScreenSide()
  const both = preview.kind !== "none" && screen.kind !== "none"
  const arrived = useArrival(preview.kind !== "none", screen.kind !== "none")
  const leaving = useLeaving(preview, screen)

  return (
    <div data-slot="slides-piece" className={cn(PIECE_SHELL, "overflow-hidden")}>
      {preview.kind === "none" && screen.kind === "none" ? (
        <Alone {...aloneLine(screen)} />
      ) : (
        // Two side columns wide or less, or a slim band, the halves stack. A
        // short slim strip has no room for two rows, so the screen side stays
        // and Preview gives way.
        <div className="flex min-h-0 flex-1 overflow-hidden piece-narrow:flex-col piece-band:piece-slim:flex-col">
          {preview.kind !== "none" ? (
            <Half
              side="preview"
              view={preview}
              alone={!both}
              status={both ? null : screen.status}
              enter={arrived === "preview"}
            />
          ) : (
            leaving === "preview" && <Leaving />
          )}
          {(both || leaving) && (
            <div
              aria-hidden
              className="mx-4 w-px shrink-0 bg-hairline piece-narrow:mx-0 piece-narrow:my-2 piece-narrow:h-px piece-narrow:w-auto piece-band:piece-slim:mx-0 piece-band:piece-slim:my-2 piece-band:piece-slim:h-px piece-band:piece-slim:w-auto piece-mini:hidden"
            />
          )}
          {screen.kind !== "none" ? (
            <Half
              side="screen"
              view={screen}
              alone={!both}
              status={both ? null : "Nothing in Preview"}
              enter={arrived === "screen"}
            />
          ) : (
            leaving === "screen" && <Leaving />
          )}
        </div>
      )}
    </div>
  )
}

const PICK = "Pick something from the Schedule, Search or a Heard card."

/** The bar's one line when nothing is cued and no list is on screen. */
function aloneLine(screen: SideView): { title: string; detail: string } {
  if (screen.blankName !== null) {
    // "B brings John 3:16 back. Or pick something…"
    return {
      title: "Screen is blank",
      detail: `${screen.status.replace(/^Screen is blank\. /, "")} Or ${PICK.charAt(0).toLowerCase()}${PICK.slice(1)}`,
    }
  }
  if (screen.busy) return { title: "Nothing cued", detail: `${screen.status} ${PICK}` }
  return { title: "Nothing cued, nothing on screen", detail: `${PICK} Enter puts it on screen.` }
}

/**
 * The side that just came in beside a list that was alone, so it slides in
 * from its own edge. It stays the same until a side comes or goes again, so
 * a render in between does not play it twice.
 */
function useArrival(hasPreview: boolean, hasScreen: boolean): Side | null {
  const [was, setWas] = useState({ hasPreview, hasScreen, arrived: null as Side | null })
  if (was.hasPreview !== hasPreview || was.hasScreen !== hasScreen) {
    const arrived =
      hasPreview && hasScreen && was.hasScreen && !was.hasPreview
        ? "preview"
        : hasPreview && hasScreen && was.hasPreview && !was.hasScreen
          ? "screen"
          : null
    setWas({ hasPreview, hasScreen, arrived })
    return arrived
  }
  return was.arrived
}

/** Whether the system asks for less motion. */
function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
}

/** How long the split takes, as the split-animate classes in index.css. */
const SPLIT_MS = 200

/**
 * The side that just went while the other stays. Its room shrinks back into
 * its edge, so the list that stays widens to fill the bar instead of jumping.
 * Null once the 200 ms are up, or under reduced motion.
 */
function useLeaving(preview: SideView, screen: SideView): Side | null {
  const hasPreview = preview.kind !== "none"
  const hasScreen = screen.kind !== "none"
  const [seen, setSeen] = useState({ hasPreview, hasScreen })
  const [leaving, setLeaving] = useState<Side | null>(null)
  if (seen.hasPreview !== hasPreview || seen.hasScreen !== hasScreen) {
    const wasBoth = seen.hasPreview && seen.hasScreen
    setSeen({ hasPreview, hasScreen })
    const goes = wasBoth && hasPreview !== hasScreen && !reducedMotion()
    setLeaving(goes ? (hasPreview ? "screen" : "preview") : null)
  }
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setLeaving(null), SPLIT_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return leaving
}

/** The room of a side that just went, shrinking into its edge. */
function Leaving() {
  return (
    <div
      data-slot="slide-half-leaving"
      aria-hidden
      className="pointer-events-none min-w-0 flex-1 split-animate-out"
    />
  )
}

interface SideView {
  kind: "none" | "list" | "media"
  item: ScheduleItem | null
  parts: Part[]
  /** The outlined row, or -1. */
  at: number
  title: string
  /** "Slide 2 of 4" and the like, or "Heard just now". */
  place: string
  pageWords?: string
  pageLabel?: string
  heard: boolean
  /** Build 2 of 3, on the outlined row of a deck on screen. */
  builds: string | null
  /** The last line under the list once the item's last part is on screen. */
  ending: string | null
  /** What this side says about itself in the other side's header when alone. */
  status: string
  /** The held item's name while the screen is blank, or null. */
  blankName: string | null
  /** Something outside the lists is on screen, such as the countdown. */
  busy?: boolean
}

const EMPTY: Omit<SideView, "status" | "blankName"> = {
  kind: "none",
  item: null,
  parts: [],
  at: -1,
  title: "",
  place: "",
  heard: false,
  builds: null,
  ending: null,
}

/** A passage or song split by its theme, the main screen and Keep words large, as the screen splits it. */
function useSlidesOf(item: ScheduleItem | null): ScheduleSlide[] {
  const scriptureTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.scriptureThemeId))
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))
  const fit = useSlideFit()
  return useMemo(
    () => (item ? slidesForItem(item, scriptureTheme, songTheme, fit) : []),
    [item, scriptureTheme, songTheme, fit],
  )
}

/**
 * The chapter of `item`'s one verse, asked for when it is not in yet. Until it
 * comes, and for anything else, this is null. `missing` says so when it could
 * not be read, since one verse alone looks like all there is.
 */
function useChapter(item: ScheduleItem | null): {
  chapter: Verse[] | null
  missing: string | null
} {
  const verse = singleVerse(item)
  const chapter = useSyncExternalStore(onChapterLoaded, () =>
    verse ? chapterOf(verse) : undefined,
  )
  const failed = useSyncExternalStore(
    onChapterLoaded,
    () => !!verse && chapterFailed(verse.translation_id, verse.book_number, verse.chapter),
  )
  useEffect(() => {
    if (verse && !chapter) {
      // `failed` says when this went wrong.
      fetchChapter(verse.translation_id, verse.book_number, verse.chapter).catch(() => {})
    }
  }, [verse, chapter])
  return {
    chapter: verse && chapter?.some((v) => v.verse === verse.verse) ? chapter : null,
    missing:
      verse && !chapter && failed
        ? `Couldn't load the rest of ${verse.book_name} ${verse.chapter}. Step on to try again.`
        : null,
  }
}

function usePreviewSide(): SideView {
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  const cuedIndex = useScheduleStore((s) => s.cuedIndex)
  const inSchedule = useScheduleStore((s) => s.items.some((i) => i.id === s.cuedItem?.id))
  const holds = usePreviewHolds()
  const mediaHeld = useBroadcastStore((s) => s.previewMedia !== null)
  const item = holds ? cuedItem : null
  const slides = useSlidesOf(item)
  const { chapter, missing } = useChapter(item)
  // Preview's frame can lag a theme change for a moment. The part is only
  // outlined while Preview holds its words, so the outline never names a
  // part Take would not air.
  const holdsPart = useBroadcastStore((s) => previewHasSlide(s, slides[cuedIndex]))
  const parts = useMemo(() => partsOf(chapter, slides, "preview"), [chapter, slides])

  return useMemo(() => {
    if (!item) return { ...EMPTY, status: "", blankName: null }
    // A heard verse or song that waits in Preview, from the heard card. Only
    // that card cues with a source other than manual, and it never adds to
    // the schedule.
    const heard = item.source !== "manual" && !inSchedule
    if (item.kind === "media") {
      return {
        ...EMPTY,
        kind: mediaHeld ? "media" : "none",
        item,
        title: item.media.name,
        place: item.media.kind === "image" ? "Image" : "Video",
        status: "",
        blankName: null,
      }
    }
    const at = chapter
      ? chapterAt(chapter, singleVerse(item)!, holdsPart)
      : holdsPart
        ? cuedIndex
        : -1
    const page = chapter && at >= 0 ? chapterPage(slides, cuedIndex) : undefined
    const place = placeOf(item, slides, at, chapter, page?.pageLabel)
    return {
      ...EMPTY,
      kind: "list",
      item,
      parts,
      at,
      title: titleOf(item, chapter),
      place: heard ? (page ? `Heard just now · ${place}` : "Heard just now") : place,
      ...page,
      heard,
      ending: missing,
      status: "",
      blankName: null,
    }
  }, [item, cuedIndex, slides, parts, chapter, missing, inSchedule, mediaHeld, holdsPart])
}

/** The name of what Enter would show, for the line at the end of an item. */
function useNextName(): string | null {
  const holds = usePreviewHolds()
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  return holds && cuedItem ? nameOf(cuedItem) : null
}

function useScreenSide(): SideView {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const onAir = useBroadcastStore((s) => programShowsItem(s, liveItem))
  const programSlideId = useBroadcastStore((s) => s.programSlide?.id)
  const held = useBroadcastStore((s) => isHeld(s) && !isOnAir(s))
  const heldName = useBroadcastStore((s) => {
    if (s.preBlackCountdown) return "the countdown"
    if (liveItem && s.preBlackSource?.startsWith(`${liveItem.id}|`)) return nameOf(liveItem)
    return s.preBlackMedia?.name ?? s.preBlackProgram?.reference ?? null
  })
  const countdown = useBroadcastStore((s) => s.programCountdown !== null)
  const anything = useBroadcastStore(isOnAir)
  const mediaOnAir = useBroadcastStore((s) => s.programMedia !== null)
  const buildStep = useBroadcastStore((s) => s.programBuildStep)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const totalBuilds = useMemo(() => totalClickSteps(programSlide), [programSlide])
  const blankKey = useBindingLabel("blank")
  const slides = useSlidesOf(liveItem)
  const { chapter, missing } = useChapter(liveItem)
  const next = useNextName()
  // A theme change can repaginate the passage after Take. The live part is
  // only red while Program's frame holds its words.
  const pageIndex = useBroadcastStore((s) => {
    if (!onAir || liveItem?.kind === "presentation") return -1
    if (programHasSlide(s, slides[liveSlideIndex])) return liveSlideIndex
    return liveItem?.kind === "scripture"
      ? slides.findIndex((slide) => programHasSlide(s, slide))
      : -1
  })
  const parts = useMemo(() => partsOf(chapter, slides, "screen"), [chapter, slides])
  const deckIndex = useMemo(
    () =>
      programSlideId === undefined
        ? -1
        : slides.findIndex((slide) => slide.slide?.id === programSlideId),
    [programSlideId, slides],
  )

  return useMemo(() => {
    if (held) {
      return {
        ...EMPTY,
        status: heldName
          ? `Screen is blank. ${blankKey} brings ${heldName} back.`
          : `Screen is blank. ${blankKey} brings it back.`,
        blankName: heldName ?? "",
      }
    }
    const none = (status: string, busy = false): SideView => ({
      ...EMPTY,
      status,
      blankName: null,
      busy,
    })
    if (!liveItem || !onAir) {
      if (countdown) return none("The countdown is on screen.", true)
      if (anything) return none("Something outside the schedule is on screen.", true)
      if (liveItem) return none("Screen is clear. Enter shows this.")
      return none("Nothing on screen. Enter shows this.")
    }
    if (liveItem.kind === "media") {
      return {
        ...EMPTY,
        kind: mediaOnAir ? "media" : "none",
        item: liveItem,
        title: liveItem.media.name,
        place: liveItem.media.kind === "image" ? "Image" : "Video",
        status: "",
        blankName: null,
      }
    }
    const at = chapter
      ? chapterAt(chapter, singleVerse(liveItem)!, pageIndex >= 0)
      : liveItem.kind === "presentation"
        ? deckIndex
        : pageIndex
    const page = chapter && at >= 0 ? chapterPage(slides, pageIndex) : undefined
    // A verse split over pages ends the chapter only on its last page.
    const lastPage = !chapter || pageIndex === slides.length - 1
    const last = at >= 0 && at === parts.length - 1 && lastPage
    const kind = kindWord(liveItem, chapter)
    return {
      ...EMPTY,
      kind: "list",
      item: liveItem,
      parts,
      at,
      title: titleOf(liveItem, chapter),
      place: placeOf(liveItem, slides, at, chapter, page?.pageLabel),
      ...page,
      builds: totalBuilds > 0 && at >= 0 ? `Build ${buildStep} of ${totalBuilds}` : null,
      ending:
        missing ?? (last ? `End of the ${kind}.${next ? ` Enter shows ${next}.` : ""}` : null),
      status: "",
      blankName: null,
    }
  }, [
    held,
    heldName,
    liveItem,
    onAir,
    countdown,
    anything,
    mediaOnAir,
    chapter,
    missing,
    slides,
    parts,
    deckIndex,
    pageIndex,
    totalBuilds,
    buildStep,
    next,
    blankKey,
  ])
}

function partsOf(chapter: Verse[] | null, slides: ScheduleSlide[], side: Side): Part[] {
  if (chapter) return chapterParts(chapter, side)
  return slideParts(
    slides,
    side === "preview"
      ? (index) => ({
          go: () => scheduleActions.previewSlide(index),
          show: () => scheduleActions.showSlide(index),
        })
      : (index) => ({ go: () => scheduleActions.selectSlide(index) }),
  )
}

function chapterPage(slides: ScheduleSlide[], index: number) {
  return slides.length > 1 && slides[index]
    ? { pageLabel: `part ${index + 1} of ${slides.length}`, pageWords: wordsOf(slides[index]) }
    : undefined
}

/** The live key of an action, as its chip reads. */
function useBindingLabel(id: ActionId): string {
  return formatBinding(useBindings()[id])
}

/** Parts of a slide list. Songs lead with the stanza's label, decks with a thumbnail. */
function slideParts(
  slides: ScheduleSlide[],
  act: (i: number) => Pick<Part, "go" | "show">,
): Part[] {
  return slides.map((slide, i) => {
    const words = wordsOf(slide)
    if (slide.slide) {
      const title = slideTitle(slide.slide.elements)
      return {
        key: slide.id,
        label: String(i + 1),
        words: title === "Untitled" ? slide.label : title,
        thumb: slide.slide,
        ...act(i),
      }
    }
    // A passage page goes by the verses on it.
    const numbers = slide.render.segments.flatMap((s) => (s.verseNumber ? [s.verseNumber] : []))
    const label =
      slide.render.song || numbers.length === 0
        ? slide.label
        : numbers.length === 1
          ? String(numbers[0])
          : `${numbers[0]}–${numbers[numbers.length - 1]}`
    return { key: slide.id, label, words, ...act(i) }
  })
}

const chapterRows = {
  preview: new WeakMap<Verse[], Part[]>(),
  screen: new WeakMap<Verse[], Part[]>(),
}

/**
 * Parts of a chapter, one per verse. They are made once per chapter and side,
 * so a step through a long chapter redraws only the rows whose state changed.
 */
function chapterParts(chapter: Verse[], side: Side): Part[] {
  let parts = chapterRows[side].get(chapter)
  if (!parts) {
    parts = chapter.map((v) => ({
      key: `v${v.verse}`,
      label: String(v.verse),
      words: v.text,
      ...(side === "preview"
        ? {
            go: () => scheduleActions.previewChapterVerse(v),
            show: () => scheduleActions.showChapterVerse(v),
          }
        : { go: () => scheduleActions.liveChapterVerse(v) }),
    }))
    chapterRows[side].set(chapter, parts)
  }
  return parts
}

/**
 * The row of a chapter that holds `verse`, or -1. A verse shown from a heard
 * card whose full text could not load has other words than the chapter's, so
 * it marks no row: the row would name words the frame does not hold.
 */
function chapterAt(chapter: Verse[], verse: Verse, inFrame: boolean): number {
  const at = chapter.findIndex((v) => v.verse === verse.verse)
  return inFrame && at >= 0 && chapter[at]!.text === verse.text ? at : -1
}

/** A part's words on one line: a song's first line, a passage's text. */
function wordsOf(slide: ScheduleSlide): string {
  if (slide.media) return slide.media.name
  const text = slide.render.segments.map((s) => s.text).join(" ")
  const first = slide.render.song ? text.split("\n").find((l) => l.trim()) : text
  return (first ?? text).replace(/\s+/g, " ").trim() || slide.render.reference
}

/** What the item is called: a reference, a title or a file name. */
function nameOf(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/** The header's title. A verse read on through its chapter goes by the chapter. */
function titleOf(item: ScheduleItem, chapter: Verse[] | null): string {
  if (chapter && item.kind === "scripture") {
    const book = item.reference.match(/^(.*\S)\s+\d+:\d+/)?.[1] ?? item.verses[0]!.book_name
    return `${book} ${item.verses[0]!.chapter}`
  }
  return nameOf(item)
}

/** The word the line at the end of an item names it by. */
function kindWord(item: ScheduleItem, chapter: Verse[] | null): string {
  if (chapter) return "chapter"
  if (item.kind === "song") return "song"
  if (item.kind === "presentation") return "deck"
  return "passage"
}

/** Where the outlined part is: "Slide 2 of 4", "Verse 17 of 35". */
function placeOf(
  item: ScheduleItem,
  slides: ScheduleSlide[],
  at: number,
  chapter: Verse[] | null,
  pageLabel: string | undefined,
): string {
  if (chapter) {
    const verse = chapter[at]
    if (!verse) return ""
    // A long verse can take more than one page. Say which one is up.
    const part = pageLabel ? ` · ${pageLabel}` : ""
    return `Verse ${verse.verse} of ${chapter.length}${part}`
  }
  if (at < 0) return ""
  const of = `${at + 1} of ${slides.length}`
  if (item.kind === "presentation") return summaryLabel(slides[at]?.slide?.id) ?? `Slide ${of}`
  if (item.kind === "song") {
    // "Verse 2 of 4" while every part is a verse, else the label and the count.
    const label = slides[at]!.label
    const allVerses = slides.every((s, i) => s.label === `Verse ${i + 1}`)
    return allVerses ? `Verse ${of}` : `${label} · ${of}`
  }
  const first = slides[at]!.render.segments.find((s) => s.verseNumber)?.verseNumber
  return first ? `Verse ${first} · ${of}` : of
}

/** The step actions and keys of each side. */
const STEPS: Record<Side, { back: ActionId; on: ActionId; move: (d: number) => void }> = {
  preview: { back: "prevSlide", on: "nextSlide", move: scheduleActions.previewAdvance },
  screen: { back: "livePrev", on: "liveNext", move: scheduleActions.liveAdvance },
}

/** One half of the bar: its header, then its list or its media bar. */
function Half({
  side,
  view,
  alone,
  status,
  enter,
}: {
  side: Side
  view: SideView
  alone: boolean
  /** What the other side says, when this one fills the bar. */
  status: string | null
  /** Just came in beside the other side. */
  enter: boolean
}) {
  const bindings = useBindings()
  const steps = STEPS[side]
  const name = side === "preview" ? "In Preview" : "On screen"
  const place = alone ? [name, view.place].filter(Boolean).join(" · ") : view.place
  // ⋯ sits at the right end of the bar: on the screen side, or on a side alone.
  const more = alone || side === "screen"
  return (
    <section
      data-slot="slide-half"
      data-side={side}
      aria-label={name}
      className={cn(
        // With room for one row only, the list sits beside the name.
        "@container/half flex min-h-0 min-w-0 flex-1 flex-col gap-2 piece-row:flex-row piece-row:items-center piece-row:gap-4",
        enter && "split-animate-in motion-reduce:animate-none",
        side === "preview" && !alone && "piece-mini:hidden",
      )}
    >
      {/* In one row the name comes first. A strip two side columns wide or
          less, or a half under 256px, gives it all the room the list leaves. */}
      <div
        data-slot="slide-half-header"
        className="flex h-8 shrink-0 items-center gap-2 whitespace-nowrap piece-row:max-w-[60%] piece-row:@max-[256px]/half:max-w-none piece-row:@max-[256px]/half:min-w-0 piece-row:@max-[256px]/half:flex-1 [@container_piece_(max-height:176px)_and_(max-width:240px)]:max-w-none [@container_piece_(max-height:176px)_and_(max-width:240px)]:min-w-0 [@container_piece_(max-height:176px)_and_(max-width:240px)]:flex-1"
      >
        <span
          aria-hidden
          data-dot={view.heard ? "heard" : side}
          // Contrast Themes keep the red of a dot over words on screen.
          data-slot={side === "screen" && view.kind === "list" ? "live-dot" : undefined}
          className={cn(
            "size-2 shrink-0 rounded-full",
            view.heard ? "bg-hear" : side === "preview" ? "bg-chalk" : "bg-live",
          )}
        />
        <h3 className="min-w-0 shrink truncate font-display text-xl leading-[1.1] font-medium text-text">
          {view.title}
        </h3>
        <span
          data-slot="slide-place"
          className="min-w-0 truncate text-sm leading-[1.3] text-text-3 tabular-nums @max-[352px]/half:hidden piece-row:@max-[640px]/half:hidden"
        >
          {place}
        </span>
        <span className="flex-1" />
        {status && (
          <span
            data-slot="slide-status"
            className="min-w-0 truncate text-sm leading-[1.3] text-text-3 @max-[544px]/half:hidden"
          >
            {status}
          </span>
        )}
        {view.kind === "list" && (
          <span
            data-slot="slide-keys"
            className="flex shrink-0 items-center gap-1 @max-[256px]/half:hidden piece-row:@max-[448px]/half:hidden"
          >
            <KeyChip side={side} label={formatBinding(bindings[steps.back])} back />
            <KeyChip side={side} label={formatBinding(bindings[steps.on])} />
          </span>
        )}
        {more && <SlidesMore />}
      </div>
      {view.kind === "media" ? (
        <StagedMedia stage={side === "preview" ? "preview" : "program"} />
      ) : (
        <PartList side={side} view={view} />
      )}
    </section>
  )
}

/** The arrows Hark draws for the default keys. Another key shows as text. */
const ARROWS: Record<string, ReactNode> = {
  "←": <ArrowLeftIcon className="size-3.5" />,
  "→": <ArrowRightIcon className="size-3.5" />,
  "↑": <ArrowUpIcon className="size-3.5" />,
  "↓": <ArrowDownIcon className="size-3.5" />,
}

/** A key that steps this side, as the keyboard sheet draws it. */
function KeyChip({ side, label, back }: { side: Side; label: string; back?: boolean }) {
  const what = side === "preview" ? "in Preview" : "on screen"
  return (
    <kbd
      title={`${back ? "Previous" : "Next"} part ${what} (${label})`}
      className="flex h-7 min-w-7 items-center justify-center rounded-sm border border-ghost px-1.5 font-sans text-sm leading-none font-medium text-text"
    >
      {ARROWS[label] ?? label}
      {ARROWS[label] && <span className="sr-only">{label}</span>}
    </kbd>
  )
}

/** ⋯: step Preview and step the screen, as the arrow keys do. */
function SlidesMore() {
  const bindings = useBindings()
  const key = (id: ActionId) => formatBinding(bindings[id])
  const items: [ActionId, string, () => void][] = [
    ["prevSlide", "Previous part in Preview", () => scheduleActions.previewAdvance(-1)],
    ["nextSlide", "Next part in Preview", () => scheduleActions.previewAdvance(1)],
    ["livePrev", "Previous part on screen", () => scheduleActions.liveAdvance(-1)],
    ["liveNext", "Next part on screen", () => scheduleActions.liveAdvance(1)],
  ]
  return (
    <PieceMore title={PIECE_TITLE}>
      {items.map(([id, label, run]) => (
        <DropdownMenuItem key={id} onSelect={run}>
          {label}
          <span className="ml-auto text-text-3">{key(id)}</span>
        </DropdownMenuItem>
      ))}
    </PieceMore>
  )
}

/** The rows of one side. Only the outlined row is a Tab stop. */
function PartList({ side, view }: { side: Side; view: SideView }) {
  const listRef = useRef<HTMLUListElement>(null)
  const { at, parts } = view
  // Keep the outlined row in view, with one row above it to read from when
  // there is room for two (a short strip has room for one). When a
  // row of this list has focus, focus follows the outline, so Enter shows the
  // part the arrows stepped to. A row reached with Tab passes its hold on
  // Space and Enter along, so Enter presses the new row and never Takes.
  useLayoutEffect(() => {
    const list = listRef.current
    const row = list?.children[at] as HTMLElement | undefined
    if (!list || !row) return
    const button = row.firstElementChild as HTMLElement | null
    if (list.contains(document.activeElement) && document.activeElement !== button) {
      if (button) keepFocus(button, focusHoldsKeys(), { preventScroll: true })
    }
    const top = row.offsetTop - list.offsetTop
    const above = top - row.offsetHeight
    if (above < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, list.clientHeight < row.offsetHeight * 2 ? top : above)
    }
  }, [at, parts])
  const where = side === "preview" ? "in Preview" : "on screen"
  // The dim column is as wide as its longest label, so the words line up
  // when verse 9 is followed by verse 10.
  const labelWidth = Math.max(0, ...parts.map((part) => part.label.length))
  return (
    // A strip two side columns wide or less, or a half under 256px in a
    // one-row strip, keeps the name and drops the list.
    <div className="flex min-h-0 flex-1 flex-col piece-row:min-w-0 piece-row:justify-center piece-row:self-stretch piece-row:@max-[256px]/half:hidden piece-tiny:hidden [@container_piece_(max-height:176px)_and_(max-width:240px)]:hidden">
      <ul
        ref={listRef}
        role="list"
        data-slot="slide-list"
        data-side={side}
        aria-label={side === "preview" ? "Parts in Preview" : "Parts on screen"}
        className="flex min-h-0 shrink flex-col overflow-y-auto piece-row:max-h-7.5"
      >
        {parts.map((part, i) => (
          <PartRow
            key={part.key}
            part={part}
            side={side}
            state={i === at ? (side === "preview" ? "in-preview" : "on-screen") : "default"}
            past={at >= 0 && i < at}
            tabStop={i === Math.max(at, 0)}
            builds={i === at ? view.builds : null}
            pageWords={i === at ? view.pageWords : undefined}
            pageLabel={i === at ? view.pageLabel : undefined}
            where={where}
            labelWidth={labelWidth}
          />
        ))}
      </ul>
      {view.ending && (
        <p
          data-slot="slide-ending"
          className="px-3 pt-1 text-sm leading-[1.3] text-text-3 piece-row:hidden"
        >
          {view.ending}
        </p>
      )}
    </div>
  )
}

type RowState = "default" | "in-preview" | "on-screen"

/**
 * A row (30 px): the dim column, then the words on one line. The ring is
 * drawn inside, so the outline never moves a row: chalk for the part Preview
 * holds, red for the part the room sees. Past rows are dimmer than the ones
 * to come. On the Preview side Enter shows the row, and is kept from the
 * global keys so it never Takes twice.
 */
const PartRow = memo(function PartRow({
  part,
  side,
  state,
  past,
  tabStop,
  builds,
  pageWords,
  pageLabel,
  where,
  labelWidth,
}: {
  part: Part
  side: Side
  state: RowState
  past: boolean
  tabStop: boolean
  builds: string | null
  pageWords?: string
  pageLabel?: string
  where: string
  /** The longest label of the list, in characters. */
  labelWidth: number
}) {
  const current = state !== "default"
  const words = pageWords ?? part.words
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!part.show || e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    if (!e.repeat) part.show()
  }
  return (
    <li className="shrink-0">
      <button
        type="button"
        tabIndex={tabStop ? 0 : -1}
        data-state={state}
        data-cursor={current || undefined}
        data-live={(side === "screen" && state === "on-screen") || undefined}
        aria-current={current ? "true" : undefined}
        aria-label={`${part.label}, ${words}${pageLabel ? `, ${pageLabel}` : ""}${current ? `, ${where}` : ""}`}
        onClick={part.go}
        onDoubleClick={side === "preview" ? part.show : undefined}
        onKeyDown={onKeyDown}
        className={cn(
          "flex h-7.5 w-full min-w-0 items-center gap-3 rounded-sm px-3 text-left text-sm leading-none outline-none focus-visible:shadow-focus",
          state === "on-screen"
            ? "inset-ring-2 inset-ring-live"
            : state === "in-preview"
              ? "inset-ring-2 inset-ring-chalk"
              : "hover:bg-control",
        )}
      >
        {part.thumb && (
          <span
            aria-hidden
            className="relative h-4.5 w-8 shrink-0 overflow-hidden rounded-xs bg-[#050508] inset-ring-1 inset-ring-hairline"
          >
            <ScaledSlideView slide={part.thumb} />
          </span>
        )}
        <span
          data-slot="slide-label"
          style={{ minWidth: `${labelWidth}ch` }}
          className={cn(
            "shrink-0 tabular-nums",
            current ? "font-semibold text-text" : "text-text-dim",
          )}
        >
          {part.label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            current ? "text-text" : past ? "text-text-3" : "text-text-2",
          )}
        >
          {words}
        </span>
        {builds && <span className="shrink-0 text-text-2 tabular-nums">{builds}</span>}
      </button>
    </li>
  )
})

/** The bar with nothing to list: a title and a line under it. */
function Alone({ title, detail }: { title: string; detail: string }) {
  return (
    // A narrow piece drops the picture and lets the title wrap, so the words
    // keep the room. A strip 384px wide or less drops the picture too. Narrow
    // and strip height, the title alone is left. One side column wide, it
    // loses the dot and steps down a size. The detail needs a band's height,
    // and there it keeps to two lines.
    <div data-slot="slides-alone" className="flex min-h-0 min-w-0 flex-1 items-start gap-4">
      <EmptyObject
        name="slides"
        className="size-16 piece-strip:size-12 piece-narrow:hidden piece-slim:hidden"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-h-8 shrink-0 items-center gap-2 piece-narrow:items-start">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full bg-text-dim piece-narrow:mt-[7px] [@container_piece_(max-width:160px)]:hidden"
          />
          <h3 className="min-w-0 flex-1 truncate font-display text-xl leading-[1.1] font-medium text-text piece-narrow:whitespace-normal piece-tiny:line-clamp-2 [@container_piece_(max-width:160px)]:text-base">
            {title}
          </h3>
          <SlidesMore />
        </div>
        <p className="text-sm leading-[1.4] text-text-3 piece-band:line-clamp-2 piece-tiny:hidden [@container_piece_(max-height:104px)]:hidden [@container_piece_(max-height:176px)_and_(max-width:240px)]:hidden">
          {detail}
        </p>
      </div>
    </div>
  )
}

/**
 * The bar of the image or video on this side. A roomy half shows every
 * setting under the bar, so trim, fit and framing need no popover.
 */
function StagedMedia({ stage }: { stage: "program" | "preview" }) {
  const media = useBroadcastStore((s) => (stage === "program" ? s.programMedia : s.previewMedia))
  const [roomy, roomyRef] = useRoomy()
  if (!media) return null
  const store = useBroadcastStore.getState()
  const onPatch = stage === "program" ? store.setProgramMedia : store.setPreviewMedia
  return (
    // A new clip starts with no trim drag in progress.
    <div
      key={media.id}
      ref={roomyRef}
      data-live={stage === "program" || undefined}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto"
    >
      <LiveMediaBar media={media} onPatch={onPatch} stage={stage} allControls={!roomy} />
      {roomy && (
        <div data-slot="inline-media-controls">
          <MediaControls media={media} onPatch={onPatch} stage={stage} noTransport />
        </div>
      )}
    </div>
  )
}

/** The least room, in rem, for the media's full controls under its bar. */
const ROOMY = { width: 36, height: 16 }

/**
 * Whether the half has room for the media's full controls under its bar.
 * Measured, not a container query, so the controls only mount when they show.
 */
function useRoomy(): [boolean, (el: HTMLDivElement | null) => (() => void) | undefined] {
  const [roomy, setRoomy] = useState(false)
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return
    const check = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setRoomy(el.clientWidth >= ROOMY.width * rem && el.clientHeight >= ROOMY.height * rem)
    }
    const sized = new ResizeObserver(check)
    sized.observe(el)
    return () => sized.disconnect()
  }, [])
  return [roomy, ref]
}
