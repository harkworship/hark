import { useMemo, useRef, useState } from "react"
import { exists } from "@tauri-apps/plugin-fs"
import { EmptyObject, EmptyState } from "@/components/ui/empty-state"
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
import { playable } from "@/lib/playable"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { useScheduleStore, scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"
import { keepFocus } from "@/engine/keymap"

type MediaFilter = "all" | "image" | "video"
type MediaView = "large" | "medium" | "small" | "tiles" | "list"
type MediaSort = "name" | "newest" | "type"

const VIEW_STORAGE_KEY = "hark.mediaView"
const SORT_STORAGE_KEY = "hark.mediaSort"

// Grid columns for each icon view. "tiles" and "list" render as rows.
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

/** Why a tile shows no picture: the file is gone, or it is there and won't play. */
type Broken = "missing" | "unplayable"

/**
 * Media library tab. Import images and videos. Click a tile to stage it in
 * Preview, double-click to take it live, or add it to the schedule. The app
 * remembers the chosen view across sessions.
 */
export function MediaTab() {
  const { items, importFiles, importDroppedFiles, present, remove } = useMedia()
  const liveMedia = useBroadcastStore((s) => s.programMedia)
  const [filter, setFilter] = useState<MediaFilter>("all")
  const allFilter = useRef<HTMLButtonElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [broken, setBroken] = useState<Map<string, Broken>>(new Map())
  const [view, setViewState] = useState<MediaView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as MediaView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSortState] = useState<MediaSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as MediaSort | null
    return saved && ["name", "newest", "type"].includes(saved) ? saved : "newest"
  })

  // The choice is saved where it is made, not in an effect.
  const setView = (v: MediaView) => {
    setViewState(v)
    localStorage.setItem(VIEW_STORAGE_KEY, v)
  }
  const setSort = (v: MediaSort) => {
    setSortState(v)
    localStorage.setItem(SORT_STORAGE_KEY, v)
  }

  // Accept images and videos dragged in from the OS file manager. Tauri's
  // drag-drop handling is off for this window, so we take the native HTML5 drop,
  // read the file bytes and pass them to the backend.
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

  const itemProps = (media: MediaItem) => ({
    media,
    isLive: liveMedia?.id === media.id,
    broken: broken.get(media.id),
    onPresent: () => present(media),
    onTake: () => {
      present(media)
      scheduleActions.commitLive()
    },
    onAdd: () => useScheduleStore.getState().addMedia(media),
    onRename: (name: string) => useMediaStore.getState().renameItem(media.id, name),
    onRemove: () => remove(media.id),
    onBroken: () => markBroken(media),
  })

  return (
    <div
      className="relative flex min-h-0 flex-auto flex-col"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-3 py-2">
        <div className="flex items-center gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              ref={f.value === "all" ? allFilter : undefined}
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                "rounded-md border px-2 py-1 text-2xs font-medium transition-colors",
                filter === f.value
                  ? "border-sel-edge bg-sel text-sel-text"
                  : "border-control-line text-text-3 hover:text-text",
              )}
            >
              {f.label}
              <span
                className={cn(
                  "ml-1 tabular-nums",
                  filter === f.value ? "text-sel-muted" : "text-text-3",
                )}
              >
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
            className="h-7 rounded-md border border-control-line bg-control px-1.5 text-2xs text-text hover:border-field-edge"
          >
            <option value="newest">Newest</option>
            <option value="name">Name</option>
            <option value="type">Type</option>
          </select>
          <div className="flex items-center gap-0.5 rounded-md border border-hairline p-0.5">
            {VIEWS.map(({ value, label, Icon }) => (
              <button
                key={value}
                title={label}
                aria-pressed={view === value}
                onClick={() => setView(value)}
                className={cn(
                  "flex size-6 items-center justify-center rounded transition-colors",
                  view === value ? "bg-sel text-sel-text" : "text-text-3 hover:text-text",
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
      ) : view === "list" || view === "tiles" ? (
        <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
          <div className={cn("grid gap-1.5", view === "tiles" ? GRID_COLS.tiles : "grid-cols-1")}>
            {shown.map((media) => (
              <MediaRow key={media.id} big={view === "tiles"} {...itemProps(media)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
          <div className={cn("grid gap-2", GRID_COLS[view])}>
            {shown.map((media) => (
              <MediaTile key={media.id} dense={view === "small"} {...itemProps(media)} />
            ))}
          </div>
        </div>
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

interface ItemProps {
  media: MediaItem
  isLive: boolean
  broken: Broken | undefined
  onPresent: () => void
  onTake: () => void
  onAdd: () => void
  onRename: (name: string) => void
  onRemove: () => void
  onBroken: () => void
}

/**
 * The item name. While `editing` it becomes a text field that commits on Enter
 * or blur and cancels on Escape. The parent's rename button sets `editing`, and
 * `onDone` clears it.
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
        "min-w-0 flex-1 rounded border border-action/60 bg-surface px-1 py-0.5 text-text outline-none focus-visible:shadow-focus",
        className,
      )}
    />
  )
}

/** Sets the dataTransfer payload so a tile can be dropped on the schedule. */
function mediaDragStart(media: MediaItem) {
  return (e: React.DragEvent) => {
    e.dataTransfer.setData("application/json", JSON.stringify({ kind: "media", media }))
    e.dataTransfer.effectAllowed = "copy"
  }
}

/** Image or muted video thumbnail. Videos get a film badge. */
function MediaThumb({
  media,
  broken,
  onBroken,
  className,
}: {
  media: MediaItem
  broken?: Broken
  onBroken?: () => void
  className?: string
}) {
  if (broken) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-control/40 text-center">
        <AlertTriangleIcon className="size-4 text-warning" />
        <span className="px-1 text-2xs text-text-3">
          {broken === "missing" ? "File missing" : "Can't play this file"}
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
          onError={onBroken}
          className={cn("h-full w-full object-cover", className)}
        />
      ) : (
        <video
          src={playable(media.src)}
          draggable={false}
          muted
          playsInline
          preload="metadata"
          // Seek just past 0 so a real frame shows as the poster.
          onLoadedMetadata={(e) => {
            try {
              e.currentTarget.currentTime = 0.1
            } catch {
              /* ignore */
            }
          }}
          onError={onBroken}
          className={cn("h-full w-full object-cover", className)}
        />
      )}
      {media.kind === "video" && (
        <FilmIcon className="absolute top-1.5 left-1.5 size-3.5 text-white/80 drop-shadow" />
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

/** Tile for the large, medium and small icon views. `dense` hides the name for small icons. */
function MediaTile({
  media,
  isLive,
  broken,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onBroken,
  dense,
}: ItemProps & { dense?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={mediaDragStart(media)}
      onClick={onPresent}
      onDoubleClick={onTake}
      data-live={isLive || undefined}
      className={cn(
        "group relative aspect-video cursor-pointer overflow-hidden rounded-md border bg-black transition-colors",
        isLive ? "border-live" : "border-hairline hover:border-action/50",
      )}
    >
      <MediaThumb media={media} broken={broken} onBroken={onBroken} />
      {isLive && (
        <span
          data-slot="live-dot"
          className="absolute top-1.5 right-1.5 size-2 animate-pulse rounded-full bg-live"
        />
      )}

      {dense ? (
        <div className={cn("absolute right-1 bottom-1 flex gap-0.5", REVEAL_IN_ROW)}>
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
            className="flex-1 truncate text-2xs text-white/90"
          />
          <ActionButtons
            onAdd={onAdd}
            onRename={() => setEditing(true)}
            onRemove={onRemove}
            className={cn("text-white/80 hover:bg-white/20 hover:text-white", REVEAL_IN_ROW)}
          />
        </div>
      )}
    </div>
  )
}

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the name. */
function MediaRow({
  media,
  isLive,
  broken,
  onPresent,
  onTake,
  onAdd,
  onRename,
  onRemove,
  onBroken,
  big,
}: ItemProps & { big?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={mediaDragStart(media)}
      onClick={onPresent}
      onDoubleClick={onTake}
      data-live={isLive || undefined}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-md border p-1.5 transition-colors",
        isLive ? "border-live bg-live/10" : "border-hairline hover:bg-control-hover",
      )}
    >
      <div
        className={cn(
          "relative shrink-0 overflow-hidden rounded bg-black",
          big ? "h-14 w-24" : "h-9 w-16",
        )}
      >
        <MediaThumb media={media} broken={broken} onBroken={onBroken} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <NameField
          name={media.name}
          editing={editing}
          onCommit={onRename}
          onDone={() => setEditing(false)}
          className="truncate text-xs text-text"
        />
        <span className="text-2xs tracking-wider text-text-3 uppercase">{media.kind}</span>
      </div>
      {isLive && (
        <span
          data-slot="live-dot"
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-live"
        />
      )}
      <div className={cn("flex shrink-0 items-center gap-0.5", REVEAL_IN_ROW)}>
        <ActionButtons
          onAdd={onAdd}
          onRename={() => setEditing(true)}
          onRemove={onRemove}
          className="text-text-3 hover:text-text"
        />
      </div>
    </div>
  )
}
