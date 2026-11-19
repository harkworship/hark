import { memo, useEffect, useMemo, useRef, useState } from "react"
import {
  MonitorPlayIcon,
  ListPlusIcon,
  Trash2Icon,
  PencilIcon,
  PencilLineIcon,
  RefreshCwIcon,
  DownloadIcon,
  LayersIcon,
  PlusIcon,
  FileUpIcon,
  Grid2x2Icon,
  LayoutGridIcon,
  Grid3x3Icon,
  LayoutListIcon,
  ListIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { usePresentations } from "@/hooks/use-presentations"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore, scheduleActions } from "@/stores"
import type { Presentation } from "@/types"

type PresView = "large" | "medium" | "small" | "tiles" | "list"
type PresSort = "newest" | "name"

const VIEW_STORAGE_KEY = "hark.presView"
const SORT_STORAGE_KEY = "hark.presSort"

const GRID_COLS: Record<"large" | "medium" | "small" | "tiles", string> = {
  large: "grid-cols-1 sm:grid-cols-2",
  medium: "grid-cols-2 sm:grid-cols-3",
  small: "grid-cols-3 sm:grid-cols-4 lg:grid-cols-5",
  tiles: "grid-cols-1 sm:grid-cols-2",
}

const VIEWS: { value: PresView; label: string; Icon: typeof LayersIcon }[] = [
  { value: "large", label: "Large", Icon: Grid2x2Icon },
  { value: "medium", label: "Medium", Icon: LayoutGridIcon },
  { value: "small", label: "Small", Icon: Grid3x3Icon },
  { value: "tiles", label: "Tiles", Icon: LayoutListIcon },
  { value: "list", label: "List", Icon: ListIcon },
]

/**
 * Presentation library tab. Click a deck to stage its first slide in Preview,
 * double-click to take it live, or add it to the schedule. The view switcher
 * and sort work like the Media tab. PowerPoint files import from the button or
 * by dropping them on the panel.
 */
export function PresentationsTab() {
  const {
    items,
    present,
    remove,
    createAndEdit,
    edit,
    importPptx,
    importDroppedPptx,
    editInPowerPoint,
    rerender,
    exportDeck,
  } = usePresentations()
  const [dragOver, setDragOver] = useState(false)
  const [view, setView] = useState<PresView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as PresView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSort] = useState<PresSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as PresSort | null
    return saved === "name" || saved === "newest" ? saved : "newest"
  })

  useEffect(() => {
    localStorage.setItem(VIEW_STORAGE_KEY, view)
  }, [view])
  useEffect(() => {
    localStorage.setItem(SORT_STORAGE_KEY, sort)
  }, [sort])

  const shown = useMemo(() => {
    const list = [...items]
    if (sort === "name") list.sort((a, b) => a.title.localeCompare(b.title))
    else list.sort((a, b) => b.createdAt - a.createdAt)
    return list
  }, [items, sort])

  // Accept .pptx files dragged in from the OS file manager. Tauri's drag-drop
  // handling is off for this window, so we take the native HTML5 drop, read the
  // file bytes and pass them to the backend parser.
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
    void importDroppedPptx(Array.from(e.dataTransfer.files))
  }

  const itemProps = (p: Presentation) => ({
    presentation: p,
    onPresent: () => present(p),
    onTake: () => {
      present(p)
      scheduleActions.commitLive()
    },
    onAdd: () => useScheduleStore.getState().addPresentation(p),
    onEdit: () => edit(p.id),
    onEditPpt: () => editInPowerPoint(p),
    onRerender: () => void rerender(p),
    isPptx: p.source?.kind === "pptx",
    onExport: () => exportDeck(p),
    onRename: (title: string) => usePresentationStore.getState().renameDeck(p.id, title),
    onRemove: () => remove(p.id),
  })

  return (
    <div
      className="relative flex min-h-0 flex-auto flex-col"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-glacier-500/60 bg-glacier-500/10">
          <span className="text-xs font-medium text-glacier-300">
            Drop .pptx or .harkpres to import
          </span>
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {items.length} {items.length === 1 ? "presentation" : "presentations"}
        </span>

        <div className="flex items-center gap-2">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as PresSort)}
            title="Sort"
            className="h-7 rounded-md border border-control-line bg-control px-1.5 text-[0.6875rem] text-foreground hover:border-field-edge"
          >
            <option value="newest">Newest</option>
            <option value="name">Name</option>
          </select>

          <div className="flex items-center gap-0.5 rounded-md border border-border p-0.5">
            {VIEWS.map(({ value, label, Icon }) => (
              <button
                key={value}
                title={label}
                onClick={() => setView(value)}
                className={cn(
                  "flex size-6 items-center justify-center rounded transition-colors",
                  view === value
                    ? "bg-sel text-sel-text"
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
            onClick={() => void importPptx()}
            title="Import a PowerPoint (.pptx) file"
          >
            <FileUpIcon className="size-3.5" />
            Import
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={() => createAndEdit()}
          >
            <PlusIcon className="size-3.5" />
            New
          </Button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <LayersIcon className="size-6 text-muted-foreground/50" />
          <p className="text-xs text-muted-foreground">
            No presentations yet. Click <span className="text-foreground">New</span> to create one,
            or <span className="text-foreground">Import</span> a PowerPoint file.
          </p>
        </div>
      ) : view === "list" || view === "tiles" ? (
        <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
          <div className={cn("grid gap-1.5", view === "tiles" ? GRID_COLS.tiles : "grid-cols-1")}>
            {shown.map((p) => (
              <PresentationRow key={p.id} big={view === "tiles"} {...itemProps(p)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 grow basis-12 overflow-y-auto p-2">
          <div className={cn("grid gap-2", GRID_COLS[view])}>
            {shown.map((p) => (
              <PresentationCard key={p.id} dense={view === "small"} {...itemProps(p)} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

interface ItemProps {
  presentation: Presentation
  onPresent: () => void
  onTake: () => void
  onAdd: () => void
  onEdit: () => void
  onEditPpt: () => void
  onRerender: () => void
  isPptx: boolean
  onExport: () => void
  onRename: (title: string) => void
  onRemove: () => void
}

/**
 * Deck title. While `editing` it becomes a text field that commits on Enter or
 * blur and cancels on Escape. The parent owns `editing`.
 */
function DeckName({
  title,
  editing,
  onCommit,
  onDone,
  className,
}: {
  title: string
  editing: boolean
  onCommit: (title: string) => void
  onDone: () => void
  className?: string
}) {
  const cancelledRef = useRef(false)

  if (!editing) return <span className={className}>{title}</span>

  const commit = (value: string) => {
    if (!cancelledRef.current) onCommit(value)
    onDone()
  }
  return (
    <input
      autoFocus
      defaultValue={title}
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
        "min-w-0 flex-1 rounded border border-primary/60 bg-background px-1 py-0.5 text-xs text-foreground outline-none",
        className,
      )}
    />
  )
}

function dragStart(p: Presentation) {
  return (e: React.DragEvent) => {
    e.dataTransfer.setData(
      "application/json",
      JSON.stringify({ kind: "presentation", presentationId: p.id }),
    )
    e.dataTransfer.effectAllowed = "copy"
  }
}

const Thumb = memo(function Thumb({ presentation }: { presentation: Presentation }) {
  const first = presentation.slides[0]
  // ScaledSlideView is memoized, so a stable flattened slide keeps it from repainting.
  const slide = useMemo(
    () => (first ? flattenForDisplay(first, presentation.master) : null),
    [first, presentation.master],
  )
  return slide ? (
    <ScaledSlideView slide={slide} />
  ) : (
    <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
      Empty
    </div>
  )
})

function Actions({
  isPptx,
  onAdd,
  onEdit,
  onEditPpt,
  onRerender,
  onExport,
  onStartRename,
  onRemove,
}: {
  isPptx: boolean
  onAdd: () => void
  onEdit: () => void
  onEditPpt: () => void
  onRerender: () => void
  onExport: () => void
  onStartRename?: () => void
  onRemove: () => void
}) {
  return (
    <>
      {isPptx ? (
        <>
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
            title="Edit in PowerPoint"
            onClick={(e) => {
              e.stopPropagation()
              onEditPpt()
            }}
          >
            <PencilIcon className="size-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
            title="Refresh slides from PowerPoint"
            onClick={(e) => {
              e.stopPropagation()
              onRerender()
            }}
          >
            <RefreshCwIcon className="size-3" />
          </Button>
        </>
      ) : (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
          title="Edit"
          onClick={(e) => {
            e.stopPropagation()
            onEdit()
          }}
        >
          <PencilIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
        title="Add to schedule"
        onClick={(e) => {
          e.stopPropagation()
          onAdd()
        }}
      >
        <ListPlusIcon className="size-3" />
      </Button>
      {onStartRename && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
          title="Rename"
          onClick={(e) => {
            e.stopPropagation()
            onStartRename()
          }}
        >
          <PencilLineIcon className="size-3" />
        </Button>
      )}
      {!isPptx && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
          title="Export as .harkpres"
          onClick={(e) => {
            e.stopPropagation()
            onExport()
          }}
        >
          <DownloadIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="size-5 shrink-0 opacity-0 group-hover:opacity-100 hover:text-warning"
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

/** Card for the large, medium and small views. `dense` hides the title bar. */
function PresentationCard({
  presentation,
  onPresent,
  onTake,
  onAdd,
  onEdit,
  onEditPpt,
  onRerender,
  isPptx,
  onExport,
  onRename,
  onRemove,
  dense,
}: ItemProps & { dense?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={dragStart(presentation)}
      onClick={onPresent}
      onDoubleClick={onTake}
      className="group cursor-pointer overflow-hidden rounded-md border border-border transition-colors hover:border-primary/50"
    >
      <div className="relative aspect-video bg-black">
        <Thumb presentation={presentation} />
        {presentation.slides.length > 0 && (
          <span className="absolute top-1.5 right-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[0.625rem] text-white">
            {presentation.slides.length}
          </span>
        )}
      </div>
      {!dense && (
        <div className="flex items-center gap-1 px-2 py-1.5">
          <MonitorPlayIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <DeckName
            title={presentation.title}
            editing={editing}
            onCommit={onRename}
            onDone={() => setEditing(false)}
            className="flex-1 truncate text-xs text-foreground"
          />
          <Actions
            isPptx={isPptx}
            onAdd={onAdd}
            onEdit={onEdit}
            onEditPpt={onEditPpt}
            onRerender={onRerender}
            onExport={onExport}
            onStartRename={() => setEditing(true)}
            onRemove={onRemove}
          />
        </div>
      )}
    </div>
  )
}

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the title. */
function PresentationRow({
  presentation,
  onPresent,
  onTake,
  onAdd,
  onEdit,
  onEditPpt,
  onRerender,
  isPptx,
  onExport,
  onRename,
  onRemove,
  big,
}: ItemProps & { big?: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <div
      draggable
      onDragStart={dragStart(presentation)}
      onClick={onPresent}
      onDoubleClick={onTake}
      className="group flex cursor-pointer items-center gap-2.5 rounded-md border border-border p-1.5 transition-colors hover:bg-muted/50"
    >
      <div
        className={cn("shrink-0 overflow-hidden rounded bg-black", big ? "h-14 w-24" : "h-9 w-16")}
      >
        <Thumb presentation={presentation} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <DeckName
          title={presentation.title}
          editing={editing}
          onCommit={onRename}
          onDone={() => setEditing(false)}
          className="truncate text-xs text-foreground"
        />
        <span className="text-[0.625rem] text-muted-foreground">
          {presentation.slides.length} {presentation.slides.length === 1 ? "slide" : "slides"}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Actions
          isPptx={isPptx}
          onAdd={onAdd}
          onEdit={onEdit}
          onEditPpt={onEditPpt}
          onRerender={onRerender}
          onExport={onExport}
          onStartRename={() => setEditing(true)}
          onRemove={onRemove}
        />
      </div>
    </div>
  )
}
