import { useState, useEffect } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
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
} from "lucide-react"
import { useScheduleStore, useBroadcastStore, scheduleActions, programShows } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import type { ScheduleItem, Song } from "@/types"

function itemLabel(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  if (item.kind === "presentation") return item.title
  return item.number != null ? `${item.number}. ${item.title}` : item.title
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
  const slideCount =
    item.kind === "song"
      ? item.sections.length
      : item.kind === "presentation"
        ? item.slides.length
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
        className={cn("size-3 shrink-0 cursor-grab text-muted-foreground/30", REVEAL_IN_ROW)}
      />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate text-sm text-foreground">{itemLabel(item)}</span>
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
      {slideCount > 1 && (
        <Badge variant="outline" className="shrink-0 text-[0.5rem]">
          {slideCount}
        </Badge>
      )}
      {item.source !== "manual" && (
        <Badge
          variant="default"
          className="shrink-0 bg-ai-direct/15 text-[0.5rem] text-ai-direct hover:bg-ai-direct/15"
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
  const liveRow = items.find((i) => i.id === liveItemId) ?? null
  const liveRowOnAir = useBroadcastStore((s) => programShows(s, liveRow, liveSlideIndex))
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

  // Keep the live or flashed item scrolled into view.
  const scrollItemIntoView = (id: string | null) => {
    if (!id) return
    const idx = items.findIndex((i) => i.id === id)
    if (idx < 0) return
    document
      .querySelector(`[data-slot="schedule-panel"] [data-schedule-idx="${idx}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }
  useEffect(() => {
    scrollItemIntoView(liveItemId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveItemId])
  useEffect(() => {
    scrollItemIntoView(highlightedId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightedId])

  return (
    <div
      data-slot="schedule-panel"
      className="flex flex-col overflow-hidden rounded-lg border border-card-edge bg-card"
    >
      <PanelHeader title="Schedule">
        <div className="flex items-center gap-2">
          <Badge variant="outline">{items.length}</Badge>
          <button
            onClick={() => useScheduleStore.getState().clearSchedule()}
            className="text-[0.625rem] text-muted-foreground transition-colors hover:text-foreground"
          >
            Clear all
          </button>
        </div>
      </PanelHeader>

      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleExternalDrop}
      >
        <div className="flex flex-col gap-0.5 p-1.5">
          {items.length === 0 && (
            <p className="p-4 text-center text-xs text-muted-foreground">
              Add or drag songs and verses here to build your service plan
            </p>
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
