import { useEffect, useMemo, useRef, useState } from "react"
import {
  ImagePlusIcon,
  FilmIcon,
  ImageIcon,
  ListPlusIcon,
  Trash2Icon,
  PencilIcon,
  Grid2x2Icon,
  LayoutGridIcon,
  Grid3x3Icon,
  LayoutListIcon,
  ListIcon,
  AlertTriangleIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { useScheduleStore, scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"

type MediaFilter = "all" | "image" | "video"
type MediaView = "large" | "medium" | "small" | "tiles" | "list"
type MediaSort = "name" | "newest" | "type"

const VIEW_STORAGE_KEY = "hark.mediaView"
const SORT_STORAGE_KEY = "hark.mediaSort"

// Grid column counts per icon-grid view; "tiles"/"list" use a row layout.
const GRID_COLS: Record<"large" | "medium" | "small" | "tiles", string> = {
  large: "grid-cols-1 sm:grid-cols-2",
  medium: "grid-cols-2 sm:grid-cols-3",
  small: "grid-cols-3 sm:grid-cols-4 lg:grid-cols-6",
  tiles: "grid-cols-1 sm:grid-cols-2",
}

const VIEWS: { value: MediaView; label: string; Icon: typeof ImageIcon }[] = [
  { value: "large", label: "Large icons", Icon: Grid2x2Icon },
  { value: "medium", label: "Medium icons", Icon: LayoutGridIcon },
  { value: "small", label: "Small icons", Icon: Grid3x3Icon },
  { value: "tiles", label: "Tiles", Icon: LayoutListIcon },
  { value: "list", label: "List", Icon: ListIcon },
]

const FILTERS: { value: MediaFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
]

/**
 * Media library tab. Import images/videos, then click a tile to stage it into
 * Preview (Take to go live), double-click to take it live, or add it to the
 * schedule. The view switcher (large/medium/small/tiles/list) changes how items
 * are laid out and is remembered across sessions.
 */
export function MediaTab() {
  const { items, importFiles, importDroppedFiles, present, remove } = useMedia()
  const liveMedia = useBroadcastStore((s) => s.programMedia)
  const [filter, setFilter] = useState<MediaFilter>("all")
  const [dragOver, setDragOver] = useState(false)
  const [missing, setMissing] = useState<Set<string>>(new Set())
  const [view, setView] = useState<MediaView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as MediaView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSort] = useState<MediaSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as MediaSort | null
    return saved && ["name", "newest", "type"].includes(saved) ? saved : "newest"
  })

  useEffect(() => {
    localStorage.setItem(VIEW_STORAGE_KEY, view)
  }, [view])
  useEffect(() => {
    localStorage.setItem(SORT_STORAGE_KEY, sort)
  }, [sort])

  // Accept image/video files dragged in from the OS file explorer. Native HTML5
  // drop is used (Tauri's own drag-drop interception is disabled on this window),
  // so we read the File bytes and hand them to the backend.
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragOver(true)
  }
  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragOver(false)
  }
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragOver(false)
    void importDroppedFiles(Array.from(e.dataTransfer.files))
  }

  const counts = useMemo(
    () => ({
      all: items.length,
      image: items.filter((i) => i.kind === "image").length,
      video: items.filter((i) => i.kind === "video").length,
    }),
    [items],
  )
  const shown = useMemo(() => {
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
  }, [items, filter, sort])

  const markMissing = (id: string) =>
    setMissing((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))

  const itemProps = (media: MediaItem) => ({
    media,
    isLive: liveMedia?.id === media.id,
    missing: missing.has(media.id),
    onPresent: () => present(media),
    onTake: () => {
      present(media)
      scheduleActions.commitLive()
    },
    onAdd: () => useScheduleStore.getState().addMedia(media),
    onRename: (name: string) => useMediaStore.getState().renameItem(media.id, name),
    onRemove: () => remove(media.id),
    onMissing: () => markMissing(media.id),
  })

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                "rounded-md border px-2 py-1 text-[0.6875rem] font-medium transition-colors",
                filter === f.value
                  ? "border-glacier-500/50 bg-glacier-500/15 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {f.label}
              <span className="ml-1 tabular-nums text-muted-foreground">
                {counts[f.value]}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as MediaSort)}
            title="Sort"
            className="h-7 rounded-md border border-border bg-background px-1.5 text-[0.6875rem] text-foreground"
          >
            <option value="newest">Newest</option>
            <option value="name">Name</option>
            <option value="type">Type</option>
          </select>
          {/* View switcher */}
          <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
            {VIEWS.map(({ value, label, Icon }) => (
              <button
                key={value}
                title={label}
                onClick={() => setView(value)}
                className={cn(
                  "flex size-6 items-center justify-center rounded transition-colors",
                  view === value
                    ? "bg-glacier-500/20 text-glacier-400"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" />
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={() => void importFiles()}
          >
            <ImagePlusIcon className="size-3.5" />
            Import
          </Button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <ImageIcon className="size-6 text-muted-foreground/50" />
          <p className="text-xs text-muted-foreground">
            No media yet — import images or videos to present them live.
          </p>
        </div>
      ) : shown.length === 0 ? (
        <p className="p-6 text-center text-xs text-muted-foreground">
          No {filter === "video" ? "videos" : "images"} in the library yet.
        </p>
      ) : view === "list" || view === "tiles" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <div
            className={cn(
              "grid gap-1.5",
              view === "tiles" ? GRID_COLS.tiles : "grid-cols-1",
            )}
          >
            {shown.map((media) => (
              <MediaRow key={media.id} big={view === "tiles"} {...itemProps(media)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <div className={cn("grid gap-2", GRID_COLS[view])}>
            {shown.map((media) => (
              <MediaTile key={media.id} dense={view === "small"} {...itemProps(media)} />
            ))}
          </div>
        </div>
      )}

      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-glacier-500/70 bg-background/80">
          <div className="flex flex-col items-center gap-2 text-sm text-foreground">
            <ImagePlusIcon className="size-6 text-glacier-400" />
            Drop images or videos to import
          </div>
        </div>
      )}
    </div>
  )
}

interface ItemProps {
  media: MediaItem
  isLive: boolean
  missing: boolean
  onPresent: () => void
  onTake: () => void
  onAdd: () => void
  onRename: (name: string) => void
  onRemove: () => void
  onMissing: () => void
}

/**
 * The item name, switching to an inline text field while `editing`. Commits on
 * Enter/blur, cancels on Escape. The parent owns `editing` (toggled from the
 * rename action button) and closes it via `onDone`.
 */
function NameField({
  name,
  editing,
  onCommit,
  onDone,
  className,
}: {
  name: string
  editing: boolean
  onCommit: (name: string) => void
  onDone: () => void
  className?: string
}) {
  const cancelledRef = useRef(false)

  if (!editing) return <span className={className}>{name}</span>

  const commit = (value: string) => {
    if (!cancelledRef.current) onCommit(value)
    onDone()
  }
  return (
    <input
      autoFocus
      defaultValue={name}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === "Enter") {
          cancelledRef.current = false
          e.currentTarget.blur()
        } else if (e.key === "Escape") {
          cancelledRef.current = true
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
      onFocus={(e) => {
        cancelledRef.current = false
        e.currentTarget.select()
      }}
      className={cn(
        "min-w-0 flex-1 rounded border border-primary/60 bg-background px-1 py-0.5 text-foreground outline-none",
        className,
      )}
    />
  )
}

/** dataTransfer payload so a tile can be dragged onto the schedule. */
function mediaDragStart(media: MediaItem) {
  return (e: React.DragEvent) => {
    e.dataTransfer.setData(
      "application/json",
      JSON.stringify({ kind: "media", media }),
    )
    e.dataTransfer.effectAllowed = "copy"
  }
}

/** Thumbnail (image frame or muted video) with a film badge for video. */
function MediaThumb({
  media,
  missing,
  onMissing,
  className,
}: {
  media: MediaItem
  missing?: boolean
  onMissing?: () => void
  className?: string
}) {
  if (missing) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-muted/40 text-center">
        <AlertTriangleIcon className="size-4 text-amber-500" />
        <span className="px-1 text-[0.5625rem] text-muted-foreground">
          File missing
        </span>
      </div>
    )
  }
  return (
    <>
      {media.kind === "image" ? (
        <img
          src={media.src}
          alt={media.name}
          draggable={false}
          onError={onMissing}
          className={cn("h-full w-full object-cover", className)}
        />
      ) : (
        <video
          src={media.src}
          draggable={false}
          muted
          playsInline
          preload="metadata"
          // Seek slightly past 0 so a real frame paints as the poster.
          onLoadedMetadata={(e) => {
            try {
              e.currentTarget.currentTime = 0.1
            } catch {
              /* ignore */
            }
          }}
          onError={onMissing}
          className={cn("h-full w-full object-cover", className)}
        />
      )}
      {media.kind === "video" && (
        <FilmIcon className="absolute left-1.5 top-1.5 size-3.5 text-white/80 drop-shadow" />
      )}
    </>
  )
}

function ActionButtons({
  onAdd,
  onRename,
  onRemove,
  className,
}: {
  onAdd: () => void
  onRename?: () => void
  onRemove: () => void
  className?: string
}) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("size-5 shrink-0", className)}
        title="Add to schedule"
        onClick={(e) => {
          e.stopPropagation()
          onAdd()
        }}
      >
        <ListPlusIcon className="size-3" />
      </Button>
      {onRename && (
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn("size-5 shrink-0", className)}
          title="Rename"
          onClick={(e) => {
            e.stopPropagation()
            onRename()
          }}
        >
          <PencilIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className={cn("size-5 shrink-0", className)}
        title="Remove from library"
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
      >
        <Trash2Icon className="size-3" />
      </Button>
    </>
  )
}

/** Icon-grid tile (large/medium/small). `dense` hides the name for small icons. */
function MediaTile({
  media,
  isLive,
  missing,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onMissing,
  dense,
}: ItemProps & { dense?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={mediaDragStart(media)}
      onClick={onPresent}
      onDoubleClick={onTake}
      className={cn(
        "group relative aspect-video cursor-pointer overflow-hidden rounded-md border bg-black transition-colors",
        isLive
          ? "border-glacier-500/60 ring-1 ring-glacier-500/50"
          : "border-border hover:border-primary/50",
      )}
    >
      <MediaThumb media={media} missing={missing} onMissing={onMissing} />
      {isLive && (
        <span className="absolute right-1.5 top-1.5 size-2 animate-pulse rounded-full bg-glacier-400" />
      )}

      {dense ? (
        <div className="absolute right-1 bottom-1 flex gap-0.5 opacity-0 group-hover:opacity-100">
          <ActionButtons
            onAdd={onAdd}
            onRemove={onRemove}
            className="bg-black/60 text-white hover:bg-black/80"
          />
        </div>
      ) : (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 to-transparent px-1.5 py-1">
          <NameField
            name={media.name}
            editing={editing}
            onCommit={onRename}
            onDone={() => setEditing(false)}
            className="flex-1 truncate text-[0.625rem] text-white/90"
          />
          <ActionButtons
            onAdd={onAdd}
            onRename={() => setEditing(true)}
            onRemove={onRemove}
            className="text-white/80 opacity-0 hover:bg-white/20 hover:text-white group-hover:opacity-100"
          />
        </div>
      )}
    </div>
  )
}

/** Row layout for list (small thumb) and tiles (larger thumb beside the name). */
function MediaRow({
  media,
  isLive,
  missing,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onMissing,
  big,
}: ItemProps & { big?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={mediaDragStart(media)}
      onClick={onPresent}
      onDoubleClick={onTake}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-md border p-1.5 transition-colors",
        isLive
          ? "border-glacier-500/60 bg-glacier-500/10"
          : "border-border hover:bg-muted/50",
      )}
    >
      <div
        className={cn(
          "relative shrink-0 overflow-hidden rounded bg-black",
          big ? "h-14 w-24" : "h-9 w-16",
        )}
      >
        <MediaThumb media={media} missing={missing} onMissing={onMissing} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <NameField
          name={media.name}
          editing={editing}
          onCommit={onRename}
          onDone={() => setEditing(false)}
          className="truncate text-xs text-foreground"
        />
        <span className="text-[0.625rem] uppercase tracking-wider text-muted-foreground">
          {media.kind}
        </span>
      </div>
      {isLive && (
        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-glacier-400" />
      )}
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
        <ActionButtons
          onAdd={onAdd}
          onRename={() => setEditing(true)}
          onRemove={onRemove}
          className="text-muted-foreground hover:text-foreground"
        />
      </div>
    </div>
  )
}
