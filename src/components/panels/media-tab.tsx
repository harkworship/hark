import { useMemo, useRef, useState, type DragEvent } from "react"
import { exists } from "@tauri-apps/plugin-fs"
import { EmptyObject, EmptyState } from "@/components/ui/empty-state"
import { ImagePlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { useScheduleStore, scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { useReachesRoom } from "@/stores/reaches-room"
import type { MediaItem } from "@/types"
import { inUse } from "@/engine/in-use"
import { keepFocus } from "@/engine/key-focus"
import { MediaBar } from "./media-bar"
import { MediaRow, MediaTile, type Broken } from "./media-items"
import { useMediaLook, type MediaFilter, type MediaSort, type MediaView } from "./media-look"
import { RemoveAsk, type Removal } from "./remove-ask"

// Grid columns for each icon view. "tiles" and "list" render as rows.
const GRID_COLS: Record<"large" | "medium" | "small" | "tiles", string> = {
  large: "grid-cols-1 sm:grid-cols-2",
  medium: "grid-cols-2 sm:grid-cols-3",
  small: "grid-cols-3 sm:grid-cols-4 lg:grid-cols-6",
  tiles: "grid-cols-1 sm:grid-cols-2",
}

/** The media of one kind, in the chosen order. */
function arranged(items: MediaItem[], filter: MediaFilter, sort: MediaSort) {
  const list = filter === "all" ? items : items.filter((i) => i.kind === filter)
  const sorted = [...list]
  if (sort === "name") {
    sorted.sort((a, b) => a.name.localeCompare(b.name))
  } else if (sort === "type") {
    sorted.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  } else {
    sorted.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
  }
  return sorted
}

/**
 * Images and videos dragged in from the OS file manager. Tauri's drag-drop
 * handling is off for this window, so we take the native HTML5 drop, read the
 * file bytes and pass them to the backend.
 */
function useFileDrop(onFiles: (files: File[]) => void) {
  const [dragOver, setDragOver] = useState(false)
  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragOver(true)
  }
  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragOver(false)
  }
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragOver(false)
    onFiles(Array.from(e.dataTransfer.files))
  }
  return { dragOver, handlers: { onDragOver, onDragLeave, onDrop } }
}

/** The files that didn't load, and why. */
function useBrokenMedia() {
  const [broken, setBroken] = useState<Map<string, Broken>>(new Map())
  // A file that loads can still fail to play, so check it's there before
  // calling it missing.
  const markBroken = (media: MediaItem) => {
    void exists(media.path)
      .catch(() => false)
      .then((there) =>
        setBroken((prev) =>
          prev.has(media.id) ? prev : new Map(prev).set(media.id, there ? "unplayable" : "missing"),
        ),
      )
  }
  return { broken, markBroken }
}

/** The library as tiles, or as rows for the list and tiles views. */
function MediaList({
  shown,
  view,
  broken,
  markBroken,
}: { shown: MediaItem[]; view: MediaView } & ReturnType<typeof useBrokenMedia>) {
  const { present, remove } = useMedia()
  const liveId = useBroadcastStore((s) => s.programMedia?.id)
  const roomOff = !useReachesRoom()
  const [removal, setRemoval] = useState<Removal | null>(null)

  /** A file nothing uses goes at once. One on screen or in the schedule is asked about. */
  const askRemove = (media: MediaItem) => {
    const body = inUse((i) => i.kind === "media" && i.media.id === media.id)
    if (body) setRemoval({ name: media.name, body, remove: () => remove(media.id) })
    else remove(media.id)
  }

  const itemProps = (media: MediaItem) => ({
    media,
    isLive: liveId === media.id,
    roomOff,
    broken: broken.get(media.id),
    onPresent: () => present(media),
    onTake: () => {
      present(media)
      scheduleActions.commitLive()
    },
    onAdd: () => useScheduleStore.getState().addMedia(media),
    onRename: (name: string) => useMediaStore.getState().renameItem(media.id, name),
    onRemove: () => askRemove(media),
    onBroken: () => markBroken(media),
  })

  const rows = view === "list" || view === "tiles"
  return (
    <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
      {rows ? (
        <div className={cn("grid gap-1.5", view === "tiles" ? GRID_COLS.tiles : "grid-cols-1")}>
          {shown.map((media) => (
            <MediaRow key={media.id} big={view === "tiles"} {...itemProps(media)} />
          ))}
        </div>
      ) : (
        <div className={cn("grid gap-2", GRID_COLS[view])}>
          {shown.map((media) => (
            <MediaTile key={media.id} dense={view === "small"} {...itemProps(media)} />
          ))}
        </div>
      )}
      <RemoveAsk removal={removal} onClose={() => setRemoval(null)} />
    </div>
  )
}

/**
 * Media library tab. Import images and videos. Click a tile to stage it in
 * Preview, double-click to take it live, or add it to the schedule. The app
 * remembers the chosen view across sessions.
 */
export function MediaTab() {
  const { items, importFiles, importDroppedFiles } = useMedia()
  const [filter, setFilter] = useState<MediaFilter>("all")
  const allFilter = useRef<HTMLButtonElement>(null)
  const look = useMediaLook()
  // Kept here so a file found broken stays marked while the filter hides the list.
  const files = useBrokenMedia()
  const { dragOver, handlers } = useFileDrop((dropped) => void importDroppedFiles(dropped))
  const shown = useMemo(() => arranged(items, filter, look.sort), [items, filter, look.sort])

  return (
    <div className="relative flex min-h-0 flex-auto flex-col" {...handlers}>
      <MediaBar
        items={items}
        filter={filter}
        onFilter={setFilter}
        look={look}
        onImport={() => void importFiles()}
        allFilter={allFilter}
      />

      {items.length === 0 ? (
        <EmptyState
          object="media"
          title="No media yet"
          detail="Add images or videos to show them during a service."
        >
          <Button variant="secondary" onClick={() => void importFiles()}>
            <ImagePlusIcon />
            Add media
          </Button>
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState
          object="media"
          title={filter === "video" ? "No videos yet" : "No images yet"}
          detail="The library has media of the other kind."
        >
          <Button
            variant="secondary"
            onClick={() => {
              // The button goes with the empty state. Focus moves to the All
              // filter it turns on, so the next Space is not Take.
              if (allFilter.current) keepFocus(allFilter.current)
              setFilter("all")
            }}
          >
            Show all media
          </Button>
        </EmptyState>
      ) : (
        <MediaList shown={shown} view={look.view} {...files} />
      )}

      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-action/70 bg-surface/80">
          <div className="flex flex-col items-center gap-2 text-sm text-text">
            <EmptyObject name="media" className="size-18" />
            Drop images or videos to import
          </div>
        </div>
      )}
    </div>
  )
}
