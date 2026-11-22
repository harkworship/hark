import { useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
  Trash2Icon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { search } from "@/search/store"
import { useScheduleStore, useBroadcastStore, scheduleActions, programShows } from "@/stores"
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
  isHighlighted,
  onDragStart,
  onDragOver,
  onDrop,
}: {
  item: ScheduleItem
  index: number
  isActive: boolean
  isLive: boolean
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
  const slideCount =
    item.kind === "song"
      ? slidesForItem(item, undefined, songTheme).length
      : deckSlides
        ? visibleSlides(deckSlides).length
        : 1

  return (
    <div
      data-schedule-idx={index}
      data-live={isLive || undefined}
      draggable
      onDragStart={() => onDragStart(index)}
      onDragOver={onDragOver}
      onDrop={() => onDrop(index)}
      onClick={() => scheduleActions.selectItem(item.id)}
      onDoubleClick={() => scheduleActions.takeItem(item.id)}
      className={cn(
        "group flex h-10 cursor-pointer items-center gap-2 rounded-md px-2 transition-colors",
        // Red stays on the row that is on air. Hearing it adds a Glacier ring.
        // A heard row stays still so its text keeps full contrast. Only the
        // Glacier dot pulses.
        isLive
          ? cn("border border-live bg-live/10", isHighlighted && "ring-2 ring-hear/50")
          : isHighlighted
            ? "border border-hear/50 bg-hear/15"
            : isActive
              ? "border border-sel-edge/50 bg-sel/10"
              : "border border-transparent hover:bg-control-hover",
      )}
    >
      <GripVerticalIcon
        className={cn("size-3 shrink-0 cursor-grab text-text-3/30", REVEAL_IN_ROW)}
      />
      <Icon className="size-3.5 shrink-0 text-text-3" />
      <span className="flex-1 truncate text-sm text-text">{itemLabel(item)}</span>
      {isLive && (
        <span
          data-slot="live-dot"
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-live"
        />
      )}
      {isHighlighted && !isLive && (
        <span
          data-slot="heard-dot"
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-hear"
        />
      )}
      {item.kind === "presentation" && slideCount === 0 && (
        <Badge variant="outline" className="shrink-0 text-2xs" title="Every slide is hidden">
          All hidden
        </Badge>
      )}
      {slideCount > 1 && (
        <Badge variant="outline" className="shrink-0 text-2xs">
          {slideCount}
        </Badge>
      )}
      {item.source !== "manual" && (
        <Badge
          variant="default"
          className="shrink-0 bg-ai-direct/15 text-2xs text-ai-direct hover:bg-ai-direct/15"
        >
          AI
        </Badge>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("shrink-0", REVEAL_IN_ROW)}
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
    <div data-slot="schedule-panel" className={PIECE_SHELL}>
      <PanelHeader
        title="Schedule"
        menu={
          <>
            <DropdownMenuItem onSelect={() => search.openFinder()}>
              <PlusIcon />
              Add item
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={items.length === 0}
              onSelect={() => useScheduleStore.getState().clearSchedule()}
            >
              <Trash2Icon />
              Clear schedule
            </DropdownMenuItem>
          </>
        }
      >
        <Badge variant="outline">{items.length}</Badge>
      </PanelHeader>

      <div
        ref={followSchedule}
        className="min-h-0 flex-1 overflow-y-auto"
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleExternalDrop}
      >
        <div className={cn("flex flex-col gap-0.5", items.length === 0 && "h-full")}>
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
