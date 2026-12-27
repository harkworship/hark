import { useMemo, useRef, useState, type DragEvent } from "react"
import { exists } from "@tauri-apps/plugin-fs"
import { EmptyObject, EmptyState } from "@/components/ui/empty-state"
import {
  ChurchIcon,
  EyeIcon,
  ImagePlusIcon,
  ListPlusIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { dragLeft, noteDragEnter } from "@/lib/drag-leave"
import { cn } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { addMedia } from "@/search/actions"
import { scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { useSettingsStore } from "@/stores/settings-store"
import type { MediaItem } from "@/types"
import { inUse } from "@/engine/in-use"
import { keepFocus, stepOff, wayBack } from "@/engine/key-focus"
import { logoGoes, setAsLogo } from "@/engine/logo"
import { inOrder, type LibraryView } from "./library-look"
import { useRowRename } from "./library-rows"
import { MediaBar } from "./media-bar"
import { MediaRow, MediaTile, type Broken, type MediaActs } from "./media-items"
import { useMediaLook, type MediaFilter, type MediaSort } from "./media-look"
import { RemoveAsk, type Removal } from "./remove-ask"
import { RowList } from "./row-list"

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
  const sorted = inOrder(
    list,
    sort === "type" ? "name" : sort,
    (media) => media.name,
    (media) => media.addedAt ?? 0,
  )
  // By name within each type, because a sort keeps the order of equals.
  return sort === "type" ? sorted.sort((a, b) => a.kind.localeCompare(b.kind)) : sorted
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
    if (dragLeft(e)) setDragOver(false)
  }
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragOver(false)
    onFiles(Array.from(e.dataTransfer.files))
  }
  return { dragOver, handlers: { onDragEnter: noteDragEnter, onDragOver, onDragLeave, onDrop } }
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
}: { shown: MediaItem[]; view: LibraryView } & ReturnType<typeof useBrokenMedia>) {
  const { present, remove } = useMedia()
  const liveId = useBroadcastStore((s) => s.programMedia?.id)
  const roomOff = !useReachesRoom()
  const logoId = useSettingsStore((s) => s.logo?.id)
  const [removal, setRemoval] = useState<Removal | null>(null)
  const { renaming, startRename, endRename } = useRowRename()

  // Made once, so the items that didn't change aren't drawn again.
  const [acts] = useState<MediaActs>(() => ({
    cue: present,
    show: (media) => {
      present(media)
      scheduleActions.commitLive()
    },
    add: addMedia,
    edit: (media, row) => startRename(media.id, row),
    rename: (media, name) => useMediaStore.getState().renameItem(media.id, name),
    endEdit: endRename,
    /** A file nothing uses goes at once. The logo, or one on screen or in the schedule, is asked about. */
    remove: (media, row) => {
      const used = inUse((i) => i.kind === "media" && i.media.id === media.id)
      const logo = logoGoes(media.id)
      const body = logo ? [logo, used, "You can't undo this."].filter(Boolean).join(" ") : used
      if (body) {
        const back = wayBack(row)
        return setRemoval({ name: media.name, body, remove: () => remove(media.id), back })
      }
      stepOff(row)
      remove(media.id)
    },
    fail: markBroken,
  }))

  const menu = (id: string, row: HTMLElement) => {
    const media = shown.find((m) => m.id === id)
    if (!media) return null
    const rename = { label: "Rename", icon: PencilIcon, onSelect: () => acts.edit(media, row) }
    return {
      title: media.name,
      spec: [
        { label: "Send to Preview", icon: EyeIcon, onSelect: () => acts.cue(media) },
        { label: "Add to schedule", icon: ListPlusIcon, onSelect: () => acts.add(media) },
        {
          label: "Use as logo",
          icon: ChurchIcon,
          disabled: media.id === logoId,
          onSelect: () => setAsLogo({ media }),
        },
        // Small icons show no name to change.
        ...(view === "small" ? [] : [rename]),
        "separator" as const,
        {
          label: "Remove from library",
          icon: Trash2Icon,
          onSelect: () => acts.remove(media, row),
        },
      ],
    }
  }

  const rows = view === "list" || view === "tiles"
  return (
    <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
      <RowList
        ids={shown.map((m) => m.id)}
        grid={view !== "list"}
        menu={menu}
        className={cn(
          "grid",
          rows ? "gap-1.5" : "gap-2",
          view === "list" ? "grid-cols-1" : GRID_COLS[view],
        )}
      >
        {(stop) =>
          shown.map((media) => {
            const isLive = liveId === media.id
            const item = {
              media,
              acts,
              isLive,
              isLogo: logoId === media.id,
              roomOff: isLive && roomOff,
              broken: broken.get(media.id),
              editing: renaming === media.id,
              tabStop: stop === media.id,
            }
            return rows ? (
              <MediaRow key={media.id} big={view === "tiles"} {...item} />
            ) : (
              <MediaTile key={media.id} dense={view === "small"} {...item} />
            )
          })
        }
      </RowList>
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
