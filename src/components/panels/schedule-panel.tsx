import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader, PieceMenu, PIECE_CARD } from "@/components/ui/panel-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import {
  BookOpenIcon,
  MusicIcon,
  ImageIcon,
  FilmIcon,
  MonitorPlayIcon,
  XIcon,
  GripVerticalIcon,
  ListIcon,
  PlusIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { search } from "@/search/store"
import {
  useScheduleStore,
  useBibleStore,
  useBroadcastStore,
  scheduleActions,
  programShows,
} from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import { visibleSlides } from "@/lib/presentation-migrate"
import { slidesForItem } from "@/lib/schedule-slides"
import type { ScheduleItem, Song } from "@/types"

function itemLabel(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  if (item.kind === "presentation") return item.title
  return item.number != null ? `${item.number}. ${item.title}` : item.title
}

/**
 * The grey line under a row's title, as in the Figma: "Hymn · 4 verses",
 * "Scripture · KJV", "Slides · 4". A passage that runs over several slides
 * says so, which is what the number badge used to show.
 */
function subLine(item: ScheduleItem, slides: number, translation: string | undefined): string {
  if (item.kind === "song") return `Hymn · ${plural(item.sections.length, "verse")}`
  if (item.kind === "media") return item.media.kind === "video" ? "Video" : "Image"
  if (item.kind === "presentation")
    return slides === 0 ? "Slides · all hidden" : `Slides · ${slides}`
  const base = translation ? `Scripture · ${translation}` : "Scripture"
  return slides > 1 ? `${base} · ${plural(slides, "slide")}` : base
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}

/** The live and heard items each schedule box last scrolled to. Kept while it is off the desk. */
const seenBy = new WeakMap<HTMLElement, { live: string | null; heard: string | null }>()

/**
 * Scroll the live item, or the item just heard, into view when it changes.
 * A return to the desk only scrolls for a change made while away, so a list
 * the operator scrolled stays put. Stable, so it binds once per showing.
 */
function followSchedule(box: HTMLDivElement | null) {
  if (!box) return
  let frame = 0
  const scrollTo = (id: string | null) => {
    if (!id) return
    const idx = useScheduleStore.getState().items.findIndex((i) => i.id === id)
    box
      .querySelector(`[data-schedule-idx="${idx}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }
  const check = (s: { liveItem: ScheduleItem | null; highlightedId: string | null }) => {
    const seen = seenBy.get(box)
    const now = { live: s.liveItem?.id ?? null, heard: s.highlightedId }
    const live = now.live !== seen?.live
    const heard = now.heard !== seen?.heard
    // A queued scroll is dropped even when nothing differs from what was
    // seen, since A to B and back to A before the frame must not show B.
    cancelAnimationFrame(frame)
    if (!live && !heard) return
    // After React has painted the row. It only counts as seen once scrolled,
    // so a box hidden before the frame scrolls when it shows again.
    frame = requestAnimationFrame(() => {
      if (live) scrollTo(now.live)
      if (heard) scrollTo(now.heard)
      seenBy.set(box, now)
    })
  }
  check(useScheduleStore.getState())
  const off = useScheduleStore.subscribe(check)
  return () => {
    off()
    cancelAnimationFrame(frame)
  }
}

function ScheduleRow({
  item,
  index,
  isActive,
  isLive,
  isNext,
  isHighlighted,
  onDragStart,
  onDragOver,
  onDrop,
}: {
  item: ScheduleItem
  index: number
  isActive: boolean
  isLive: boolean
  isNext: boolean
  isHighlighted: boolean
  onDragStart: (i: number) => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (i: number) => void
}) {
  const Icon =
    item.kind === "song"
      ? MusicIcon
      : item.kind === "media"
        ? item.media.kind === "video"
          ? FilmIcon
          : ImageIcon
        : item.kind === "presentation"
          ? MonitorPlayIcon
          : BookOpenIcon
  // A deck counts the slides it airs now, from the library copy when there is one.
  const deckSlides = usePresentationStore((s) =>
    item.kind === "presentation"
      ? (s.items.find((p) => p.id === item.presentationId)?.slides ?? item.slides)
      : null,
  )
  // A hymn counts the slides the song theme makes of it.
  const songTheme = useBroadcastStore((s) =>
    item.kind === "song" ? s.themes.find((t) => t.id === s.songThemeId) : undefined,
  )
  const translation = useBibleStore((s) =>
    item.kind === "scripture"
      ? s.translations.find((t) => t.id === item.verses[0]?.translation_id)?.abbreviation
      : undefined,
  )
  const slideCount =
    item.kind === "song"
      ? slidesForItem(item, undefined, songTheme).length
      : deckSlides
        ? visibleSlides(deckSlides).length
        : 1
  const sub = subLine(item, slideCount, translation)
  // The row on air keeps its red edge on the dark card, selected or not.
  const white = isActive && !isLive
  // Hark added this item from what it heard, not the operator.
  const fromHark = item.source !== "manual"

  return (
    <div
      data-schedule-idx={index}
      data-live={isLive || undefined}
      data-selected={isActive || undefined}
      draggable
      onDragStart={() => onDragStart(index)}
      onDragOver={onDragOver}
      onDrop={() => onDrop(index)}
      onClick={() => scheduleActions.selectItem(item.id)}
      onDoubleClick={() => scheduleActions.takeItem(item.id)}
      className={cn(
        "group relative flex min-h-12 cursor-pointer items-center gap-3 rounded-chip border px-3 py-2 transition-colors",
        // The selected row is white with dark text. Red stays on the row that
        // is on air, and hearing a row adds a Glacier edge. A heard row stays
        // still so its text keeps full contrast. Only the Glacier dot pulses.
        white
          ? "border-sel-edge bg-sel text-sel-text"
          : isLive
            ? "border-live"
            : isHighlighted
              ? "border-hear/50 bg-hear/15"
              : "border-transparent hover:bg-control-hover",
        isLive && isHighlighted && "ring-2 ring-hear/50",
      )}
    >
      <GripVerticalIcon
        className={cn("absolute left-0 size-3 shrink-0 cursor-grab text-text-3/30", REVEAL_IN_ROW)}
      />
      <Icon className={cn("size-5 shrink-0", white ? "text-sel-text" : "text-text")} />
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-semibold", white ? "text-sel-text" : "text-text")}>
          {itemLabel(item)}
        </p>
        <p
          className={cn(
            "flex items-center gap-1 truncate text-sm",
            white ? "text-sel-muted" : "text-text-2",
          )}
          title={
            item.kind === "presentation" && slideCount === 0 ? "Every slide is hidden" : undefined
          }
        >
          {fromHark && (
            <>
              <SparklesIcon className="size-3 shrink-0" aria-hidden />
              <span className="sr-only">Added by Hark, </span>
            </>
          )}
          <span className="truncate">{sub}</span>
        </p>
      </div>
      {isHighlighted && !isLive && (
        <span
          data-slot="heard-dot"
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-hear"
        />
      )}
      {isLive && (
        <Badge variant="live" data-slot="live-tag">
          <span
            data-slot="live-dot"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-on-live"
          />
          On air
        </Badge>
      )}
      {isNext && !isLive && <Badge>Next</Badge>}
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn(
          // Takes no room until the row is hovered or focused, so the tags
          // keep the right edge.
          "-ml-3 w-0 shrink-0 overflow-hidden group-focus-within:ml-0 group-focus-within:w-6 group-hover:ml-0 group-hover:w-6",
          REVEAL_IN_ROW,
        )}
        aria-label={`Remove ${itemLabel(item)}`}
        onClick={(e) => {
          e.stopPropagation()
          useScheduleStore.getState().removeItem(item.id)
        }}
      >
        <XIcon className="size-2.5" />
      </Button>
    </div>
  )
}

export function SchedulePanel() {
  const items = useScheduleStore((s) => s.items)
  const activeItemId = useScheduleStore((s) => s.activeItemId)
  const liveItemId = useScheduleStore((s) => s.liveItem?.id ?? null)
  // A row is red only while Program shows its current content. Detection can
  // refine a taken verse in place, which keeps the id but not the words.
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  const liveRow = items.find((i) => i.id === liveItemId) ?? null
  const liveRowOnAir = useBroadcastStore((s) =>
    programShows(s, liveRow, liveSlideIndex, gapSlideId),
  )
  const highlightedId = useScheduleStore((s) => s.highlightedId)
  const nextItemId = useScheduleStore((s) => s.cuedItem?.id ?? null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  const handleDrop = (toIndex: number) => {
    if (dragIndex !== null && dragIndex !== toIndex) {
      useScheduleStore.getState().reorderItems(dragIndex, toIndex)
    }
    setDragIndex(null)
  }

  // Accept a verse dragged in from the Book or Context results.
  const handleExternalDrop = (e: React.DragEvent) => {
    const raw = e.dataTransfer.getData("application/json")
    if (!raw) return
    e.preventDefault()
    try {
      const p = JSON.parse(raw)
      if (p.kind === "scripture" && p.verse) {
        useScheduleStore
          .getState()
          .addScripture(
            [p.verse],
            p.reference ?? `${p.verse.book_name} ${p.verse.chapter}:${p.verse.verse}`,
            { source: "manual" },
          )
      } else if (p.kind === "media" && p.media) {
        useScheduleStore.getState().addMedia(p.media)
      } else if (p.kind === "song" && p.id != null) {
        // The library list only has a summary, so fetch the full song. get_song
        // needs a hymnal slug, and payloads without one default to "sda".
        void invoke<Song | null>("get_song", { hymnal: p.hymnal ?? "sda", id: p.id })
          .then((song) => {
            if (song) useScheduleStore.getState().addSong(song)
          })
          .catch(() => {})
      } else if (p.kind === "presentation" && p.presentationId) {
        const pres = usePresentationStore.getState().items.find((i) => i.id === p.presentationId)
        if (pres) useScheduleStore.getState().addPresentation(pres)
      }
    } catch {
      /* ignore malformed payloads */
    }
  }

  return (
    <div data-slot="schedule-panel" className={PIECE_CARD}>
      <PanelHeader title="Schedule">
        <PieceMenu label="Schedule options">
          <DropdownMenuItem
            disabled={items.length === 0}
            onSelect={() => useScheduleStore.getState().clearSchedule()}
          >
            <Trash2Icon />
            Clear all
            <span className="ml-auto text-text-2">{items.length}</span>
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>

      <div
        ref={followSchedule}
        className="min-h-0 flex-1 overflow-y-auto"
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleExternalDrop}
      >
        <div className={cn("flex flex-col gap-0.5 px-2.5 pb-3", items.length === 0 && "h-full")}>
          {items.length === 0 && (
            <EmptyState
              icon={ListIcon}
              title="Nothing planned yet"
              detail="Add scripture, songs and slides in the order you will use them."
            >
              <Button onClick={() => search.openFinder()}>
                <PlusIcon />
                Add item
              </Button>
            </EmptyState>
          )}
          {items.map((item, idx) => (
            <ScheduleRow
              key={item.id}
              item={item}
              index={idx}
              isActive={item.id === activeItemId}
              isLive={liveRowOnAir && item === liveRow}
              isNext={item.id === nextItemId}
              isHighlighted={item.id === highlightedId}
              onDragStart={setDragIndex}
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
