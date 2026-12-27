import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
  type WheelEvent,
} from "react"
import { PanelHeader, TITLE_GIVES_WAY } from "@/components/ui/panel-header"
import { BAND_SLIM_COLUMN, PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { StudioContextMenu, type MenuSpec } from "@/components/ui/menu"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import { Reference } from "@/components/ui/reference"
import { ArrowUpRightIcon, ListPlusIcon, Trash2Icon, XIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import {
  useBroadcastStore,
  useBibleStore,
  useDetectionStore,
  useScheduleStore,
  useSettingsStore,
  useSongDetectionStore,
} from "@/stores"
import { isCleared } from "@/stores/broadcast-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { keyOf as songKey } from "@/stores/song-detection-store"
import {
  addHeardVerse,
  cueHeardSong,
  cueHeardVerse,
  drawsHeard,
  heardEntries,
  resolveHeardSong,
  showHeardSong,
  showHeardVerse,
  type HeardEntry,
} from "@/engine/heard-today"
import { songOnAir, verseOnAir } from "@/engine/heard-shown"
import { SETTLE_MS } from "@/engine/island"
import { focusHoldsKeys, keepFocus, pressesRow } from "@/engine/key-focus"
import { clearHeardToday } from "@/engine/undo-clear"
import { afterAim } from "@/lib/aim"
import { doublePress } from "@/lib/double-click"
import { fadeEdges } from "@/lib/fade-edges"
import { scrollBehavior } from "@/lib/motion"
import { pressedAt } from "@/lib/pressed-at"
import { cn } from "@/lib/utils"
import type { DetectionResult, SongDetectionResult } from "@/types"

const SOURCE_LABEL: Record<string, string> = {
  direct: "Said outright",
  quote: "Quoted",
  vector: "Close in meaning",
  "hymn-number": "Hymn number said",
  "hymn-code": "Hymn code said",
  title: "Title said",
  similar: "Sounded like it",
}

/** How Hark found it and how sure it is, for the tooltip and the row menu. */
function howHeard(source: string, confidence: number): string {
  return `${SOURCE_LABEL[source] ?? source} · ${Math.round(confidence * 100)}% sure`
}

const CLOCK = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" })

/** Time heard as "10:42", without AM or PM (Figma "Heard row"). */
function clock(at: number): string {
  return CLOCK.formatToParts(at)
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim()
}

/** The newest row says "Just now" for this long after it was heard. */
const JUST_NOW_MS = 60_000

/** True while `at` is within {@link JUST_NOW_MS}, and flips once it is not. */
function useJustNow(at: number | undefined): boolean {
  // The `at` that has run out. A newer `at` is fresh again without a reset.
  const [staleAt, setStaleAt] = useState<number | undefined>(() =>
    at !== undefined && Date.now() - at >= JUST_NOW_MS ? at : undefined,
  )
  useEffect(() => {
    if (at === undefined) return
    const t = setTimeout(() => setStaleAt(at), at + JUST_NOW_MS - Date.now())
    return () => clearTimeout(t)
  }, [at])
  return at !== undefined && staleAt !== at
}

type RowState = "show" | "on-air" | "shown"

/** A side column of a window 1280 wide or less, where the word would push most references to a second line. */
const ROUND_WHEN_NARROW =
  "@max-[212px]/heard-card:size-10 @max-[212px]/heard-card:px-0! @max-[212px]/heard-card:[&>span]:sr-only"
/** The tag takes its share of the row, so Show gives way sooner beside it. */
const ROUND_BESIDE_SHOWN =
  "@max-[280px]/heard-card:size-10 @max-[280px]/heard-card:px-0! @max-[280px]/heard-card:[&>span]:sr-only"

/**
 * A heard verse or song (Figma "Heard row"): the reference with Show or an On
 * air tag, then the verse and when it was heard. One shown before says so and
 * keeps Show, since a preacher comes back to a verse. "Maybe" goes over one
 * Hark isn't sure of, as on the heard card. Right click,
 * Shift F10 or the menu key open its menu, with Add to schedule and how Hark
 * heard it. Enter or Space on a row reached with Tab puts it in Preview.
 * Double click shows it.
 */
function HeardRow({
  reference,
  text,
  meta,
  heardAt,
  newest,
  state,
  source,
  confidence,
  onCue,
  onShow,
  onSchedule,
  onRemove,
}: {
  reference: string
  text: string
  /** The translation or hymnal after the time. */
  meta: string
  heardAt: number | undefined
  newest: boolean
  state: RowState
  source: string
  confidence: number
  /** Put it in Preview. */
  onCue: () => void
  onShow: () => void
  onSchedule: () => void
  onRemove: () => void
}) {
  const justNow = useJustNow(newest ? heardAt : undefined)
  const maybe = useSettingsStore((s) => confidence < s.confidenceThreshold)
  const how = howHeard(source, confidence)
  const when = justNow ? "Just now" : heardAt !== undefined ? clock(heardAt) : null
  const spec: MenuSpec = [
    { label: "Show", icon: ArrowUpRightIcon, onSelect: onShow },
    { label: "Add to schedule", icon: ListPlusIcon, onSelect: onSchedule },
    "separator",
    { label: how, disabled: true },
    { label: "Remove from heard today", icon: XIcon, onSelect: onRemove },
  ]

  return (
    <StudioContextMenu spec={spec} title={reference}>
      <div
        data-slot="heard-row"
        data-heard={state}
        role="group"
        aria-label={maybe ? `Maybe ${reference}` : reference}
        aria-description={`${how}. Enter puts it in Preview. Shift F10 opens its menu.`}
        tabIndex={0}
        className="@container/heard-card flex shrink-0 flex-col gap-1.5 rounded-md bg-inset p-3 outline-none focus-visible:shadow-focus piece-strip:w-64 piece-strip:max-w-full piece-strip:justify-center piece-strip:py-1.5 piece-thin:py-0 [@container_piece_(56px<height<=72px)]:py-0.5"
        onDoubleClick={doublePress(onShow)}
        onKeyDown={(e) => {
          if (pressesRow(e)) onCue()
        }}
      >
        {/* One side column wide, Show goes under the reference so the
            reference keeps the width. A strip has no height for that. */}
        <div className="flex min-h-10 flex-wrap items-center gap-2 piece-strip:flex-nowrap">
          <div className="min-w-0 grow basis-16" title={`${reference} · ${how}`}>
            {maybe && <p className="text-xs leading-none font-semibold text-text-2">Maybe</p>}
            <p className="font-display text-xl leading-tight font-medium text-text @max-[160px]/heard-card:text-base">
              <Reference name={reference} className="flex-wrap piece-strip:flex-nowrap" />
            </p>
          </div>
          {/* In the smallest card the On air tag shrinks to its dot and Shown
              moves to the last line, so the reference can be read. */}
          {state === "shown" && (
            <Badge variant="outline" className="@max-[160px]/heard-card:hidden">
              Shown
            </Badge>
          )}
          {state === "on-air" ? (
            <AirTag />
          ) : (
            // In a narrow card Show becomes a circle, so the reference keeps the room.
            <Button
              variant="secondary"
              className={state === "shown" ? ROUND_BESIDE_SHOWN : ROUND_WHEN_NARROW}
              onClick={onShow}
              aria-label={`Show ${reference}`}
            >
              <ArrowUpRightIcon />
              <span>Show</span>
            </Button>
          )}
        </div>
        {text && (
          <p className="line-clamp-3 text-base leading-[1.45] tracking-[-0.005em] text-text-2 piece-strip:hidden">
            {text}
          </p>
        )}
        <p
          data-part="meta"
          className={cn(
            "text-sm leading-[1.4] tracking-[-0.005em] piece-strip:hidden",
            justNow || (newest && when === null) ? "text-hear" : "text-text-2",
          )}
        >
          {[when, meta].filter(Boolean).join(" · ")}
          {state === "shown" && (
            <span className="hidden @max-[160px]/heard-card:inline"> · Shown</span>
          )}
        </p>
      </div>
    </StudioContextMenu>
  )
}

/** The tag of the row on screen. It asks for itself, so the other rows don't redraw. */
function AirTag() {
  const roomOff = !useReachesRoom()
  return (
    <Badge
      variant={roomOff ? "destructive" : "live"}
      title={roomOff ? ROOM_OFF_WHY : undefined}
      className={cn(
        "@max-[160px]/heard-card:size-2.5 @max-[160px]/heard-card:p-0",
        roomOff && "@max-[160px]/heard-card:bg-warning",
      )}
    >
      <span className="@max-[160px]/heard-card:sr-only">{roomOff ? "Screen off" : "On air"}</span>
    </Badge>
  )
}

function useTranslationAbbr(translationId: number): string {
  return useBibleStore((s) => {
    const id = translationId || s.activeTranslationId
    return s.translations.find((t) => t.id === id)?.abbreviation ?? ""
  })
}

/** A verse heard. Rows are kept as they are when another is heard. */
const DetectionRow = memo(function DetectionRow({
  detection,
  newest,
}: {
  detection: DetectionResult
  newest: boolean
}) {
  const heardAt = useDetectionStore((s) => s.heardAt[detection.verse_ref])
  const shown = useDetectionStore((s) => s.shownAt[detection.verse_ref] !== undefined)
  const onAir = useBroadcastStore((s) => verseOnAir(detection, s.program))
  const cleared = useBroadcastStore(isCleared)
  const translation = useTranslationAbbr(detection.translation_id)

  return (
    <HeardRow
      reference={detection.verse_ref}
      text={detection.verse_text}
      meta={translation}
      heardAt={heardAt}
      newest={newest}
      state={onAir && !cleared ? "on-air" : onAir || shown ? "shown" : "show"}
      source={detection.source}
      confidence={detection.confidence}
      onCue={() => void cueHeardVerse(detection)}
      onShow={() => void showHeardVerse(detection)}
      onSchedule={() => void addHeardVerse(detection)}
      onRemove={() => useDetectionStore.getState().removeDetection(detection.verse_ref)}
    />
  )
})

const SongDetectionRow = memo(function SongDetectionRow({
  detection,
  newest,
}: {
  detection: SongDetectionResult
  newest: boolean
}) {
  const key = songKey(detection)
  const heardAt = useSongDetectionStore((s) => s.heardAt[key])
  const shown = useSongDetectionStore((s) => s.shownAt[key] !== undefined)
  const onAir = useBroadcastStore((s) => songOnAir(detection, s.program))
  const cleared = useBroadcastStore(isCleared)

  const handleSchedule = async () => {
    // Detections only carry metadata, so fetch the full song with its stanzas.
    const song = await resolveHeardSong(detection)
    if (!song) return
    useScheduleStore.getState().addSong(song, {
      source: "ai-direct",
      confidence: detection.confidence,
    })
  }

  return (
    <HeardRow
      reference={
        detection.number != null ? `#${detection.number} · ${detection.title}` : detection.title
      }
      text=""
      meta={detection.collection}
      heardAt={heardAt}
      newest={newest}
      state={onAir && !cleared ? "on-air" : onAir || shown ? "shown" : "show"}
      source={detection.source}
      confidence={detection.confidence}
      onCue={() => void cueHeardSong(detection)}
      onShow={() => void showHeardSong(detection)}
      onSchedule={() => void handleSchedule()}
      onRemove={() => useSongDetectionStore.getState().removeSongDetection(key)}
    />
  )
})

/** Verses and songs together, newest heard first. */
function useEntries(): HeardEntry[] {
  const detections = useDetectionStore((s) => s.detections)
  const verseAt = useDetectionStore((s) => s.heardAt)
  const songs = useSongDetectionStore((s) => s.songDetections)
  const songAt = useSongDetectionStore((s) => s.heardAt)
  return heardEntries(detections, verseAt, songs, songAt)
}

/**
 * The rows to draw. One heard while the pointer is on its way to a row waits,
 * since the newest goes on top and pushes the rest down: the press meant for
 * one verse would show another. `tooSoon` turns away a press made just as the
 * rows moved.
 */
function useSteadyRows(list: RefObject<HTMLElement | null>, entries: HeardEntry[]) {
  const order = entries.map((e) => e.key).join("\n")
  const [drawn, setDrawn] = useState({ order, at: 0 })
  const rows =
    order === drawn.order
      ? entries
      : drawn.order.split("\n").flatMap((key) => entries.find((e) => e.key === key) ?? [])
  // An empty list has no row to press by mistake.
  if (order !== drawn.order && rows.length === 0) setDrawn({ order, at: drawn.at })
  const top = rows[0]?.key

  useLayoutEffect(() => {
    const catchUp = () => setDrawn({ order, at: Date.now() })
    const forget = drawsHeard({ top, movedAt: drawn.at, catchUp })
    const callOff =
      list.current && order !== drawn.order ? afterAim(list.current, catchUp) : undefined
    return () => {
      forget()
      callOff?.()
    }
  }, [list, order, drawn, top])

  const tooSoon = (e: MouseEvent) => {
    // A key presses the button that has focus, wherever it moved to.
    if (e.detail > 0 && pressedAt() - drawn.at < SETTLE_MS) e.stopPropagation()
  }
  return { rows, tooSoon }
}

/**
 * How many rows sit below the visible part of the list, kept up to date as
 * the list scrolls, resizes or changes.
 */
function useRowsBelow() {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [below, setBelow] = useState(0)

  const measure = useCallback(() => {
    const list = listRef.current
    if (!list) return
    const bottom = list.getBoundingClientRect().bottom
    let n = 0
    for (const row of list.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')) {
      if (row.getBoundingClientRect().bottom > bottom + 1) n++
    }
    setBelow(n)
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const frame = requestAnimationFrame(measure)
    list.addEventListener("scroll", measure, { passive: true })
    const unfade = fadeEdges(list)
    // Rows come and go, and a row grows when its tag changes.
    const mo = new MutationObserver(measure)
    mo.observe(list, { childList: true, subtree: true })
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    ro?.observe(list)
    return () => {
      cancelAnimationFrame(frame)
      list.removeEventListener("scroll", measure)
      unfade?.()
      mo.disconnect()
      ro?.disconnect()
    }
  }, [measure])

  /** Bring the first row that is out of view to the top of the list. */
  const seeMore = () => {
    const list = listRef.current
    if (!list) return
    const bottom = list.getBoundingClientRect().bottom
    const next = Array.from(list.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')).find(
      (row) => row.getBoundingClientRect().bottom > bottom + 1,
    )
    next?.scrollIntoView({ block: "start", behavior: scrollBehavior() })
    if (next) keepFocus(next, focusHoldsKeys(), { preventScroll: true })
  }

  /** In a strip the cards run sideways, so a plain mouse wheel moves them too. */
  const wheel = (e: WheelEvent<HTMLDivElement>) => {
    const list = e.currentTarget
    if (list.scrollWidth <= list.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
    list.scrollLeft += e.deltaY
  }

  return { listRef, below, seeMore, wheel }
}

export function DetectionsPanel() {
  const entries = useEntries()
  const { listRef, below, seeMore, wheel } = useRowsBelow()
  const { rows, tooSoon } = useSteadyRows(listRef, entries)

  return (
    // A strip under 72px tall trims its padding so a card's 44px row fits.
    <div
      data-slot="detections-panel"
      className={cn(
        PIECE_SHELL,
        BAND_SLIM_COLUMN,
        "h-full [@container_piece_(max-height:72px)]:py-1.5",
      )}
    >
      <PanelHeader
        title="Heard today"
        className={TITLE_GIVES_WAY}
        menu={
          <DropdownMenuItem disabled={entries.length === 0} onSelect={clearHeardToday}>
            <Trash2Icon />
            Clear heard today
          </DropdownMenuItem>
        }
      />

      {/* At strip height the cards run sideways and show only the reference
          and Show. A tiny band still has a row for them under the header. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 piece-band:piece-tiny:flex!">
        <div
          ref={listRef}
          onWheel={wheel}
          onClickCapture={tooSoon}
          onDoubleClickCapture={tooSoon}
          // The margin and padding leave room for the ring around a focused card, and
          // on the right for the scroll bar, which would come close over Show.
          className="-m-1 -mr-3 min-h-0 flex-1 scroll-px-1 fade-edges overflow-y-auto p-1 pr-3 piece-strip:overflow-x-auto piece-strip:overflow-y-hidden piece-strip:[--fade:0px]"
        >
          <div className="flex min-h-full flex-col gap-2 piece-strip:flex-row">
            {entries.length === 0 && (
              <EmptyState
                object="found"
                title="No verses yet"
                detail="Verses Hark hears are listed here, ready to show."
              />
            )}
            {rows.map((e) =>
              e.kind === "song" ? (
                <SongDetectionRow key={e.key} detection={e.detection} newest={e === entries[0]} />
              ) : (
                <DetectionRow key={e.key} detection={e.detection} newest={e === entries[0]} />
              ),
            )}
          </div>
        </div>

        {below > 0 && (
          <div
            data-part="footer"
            className="flex h-10 shrink-0 items-center gap-2 pl-3 piece-strip:hidden"
          >
            <span className="min-w-0 flex-1 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2">
              {below} earlier
            </span>
            <Button variant="secondary" onClick={seeMore} title="Scroll to the earlier ones">
              See all
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
