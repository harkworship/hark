import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react"
import {
  ListPlusIcon,
  Trash2Icon,
  PencilIcon,
  PencilLineIcon,
  PaletteIcon,
  RefreshCwIcon,
  DownloadIcon,
  PlusIcon,
  FolderOpenIcon,
  ChevronDownIcon,
  CheckIcon,
  ArrowUpRightIcon,
  FileTextIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import { notify } from "@/engine/notify"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { draft } from "@/lib/ai-deck/draft"
import { dragCarries, route, stashDropped, type DropKind } from "@/lib/ai-deck/drop"
import { useJobStore } from "@/lib/ai-deck/job-store"
import { usePresentations } from "@/hooks/use-presentations"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore, scheduleActions } from "@/stores"
import type { Presentation } from "@/types"

// The Hark Builder's parts load the first time the Slides tab shows them, so
// the main window doesn't carry them for operators who never open it.
const Composer = lazy(() =>
  import("@/components/panels/builder/composer").then((m) => ({ default: m.Composer })),
)
const BuilderBar = lazy(() =>
  import("@/components/panels/builder/builder-bar").then((m) => ({ default: m.BuilderBar })),
)
const JobCard = lazy(() =>
  import("@/components/panels/builder/job-card").then((m) => ({ default: m.JobCard })),
)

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

const VIEWS: { value: PresView; label: string }[] = [
  { value: "large", label: "Large" },
  { value: "medium", label: "Medium" },
  { value: "small", label: "Small" },
  { value: "tiles", label: "Tiles" },
  { value: "list", label: "List" },
]

const SORTS: { value: PresSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name" },
]

/** The pill the Sort, View and row buttons share. */
const PILL =
  "h-9 gap-2 rounded-full border border-field-edge bg-transparent px-3.5 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus aria-expanded:bg-control-hover"

/** "6 slides · Hark · 17 Nov", with PowerPoint for a deck that was imported. */
function meta(p: Presentation): string {
  const n = p.slides.length
  const from = p.source?.kind === "pptx" ? "PowerPoint" : "Hark"
  const date = new Date(p.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  return `${n} ${n === 1 ? "slide" : "slides"} · ${from} · ${date}`
}

interface DropState {
  kind: DropKind
  /** The file's name, known once it has been dropped. */
  name?: string
  /** Stays up after the drop until it is dismissed, because nothing was imported. */
  held?: boolean
}

/**
 * Presentation library tab. The Hark Builder sits above the grid. Click a
 * deck to stage its first slide in Preview and select it, so the action bar
 * can add it to the schedule or open it in the Studio. A deck the Builder
 * finishes is selected without going to Preview. Double-click takes it live.
 * Drop a deck to import it or a notes file to attach it to the Builder.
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
  const phase = useJobStore((s) => s.phase)
  const doneId = useJobStore((s) => s.deckId)
  const [drop, setDrop] = useState<DropState | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [seenDone, setSeenDone] = useState<string | null>(null)
  const [view, setViewState] = useState<PresView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as PresView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSortState] = useState<PresSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as PresSort | null
    return saved === "name" || saved === "newest" ? saved : "newest"
  })

  // A deck the Builder just finished is picked, so it is the one in view.
  if (phase === "done" && doneId && doneId !== seenDone) {
    setSeenDone(doneId)
    setSelectedId(doneId)
  }

  // The choice is saved where it is made, not in an effect.
  const setView = (v: PresView) => {
    setViewState(v)
    localStorage.setItem(VIEW_STORAGE_KEY, v)
  }
  const setSort = (v: PresSort) => {
    setSortState(v)
    localStorage.setItem(SORT_STORAGE_KEY, v)
  }

  const shown = useMemo(() => {
    const list = [...items]
    if (sort === "name") list.sort((a, b) => a.title.localeCompare(b.title))
    else list.sort((a, b) => b.createdAt - a.createdAt)
    return list
  }, [items, sort])

  const selected = items.find((p) => p.id === selectedId) ?? null

  // A refusal that was held stays until it is dismissed with Esc or a click.
  // The Library dialog closes on Esc too, so this takes the key first, in the
  // capture phase, and stops it there: one Esc closes the card, the next closes the Library.
  const held = drop?.held
  useEffect(() => {
    if (!held) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.stopPropagation()
      setDrop(null)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [held])

  // Files come from the OS file manager. Tauri's drag-drop handling is off for
  // this window, so we take the native HTML5 drop and read the bytes.
  const onDragOver = (e: React.DragEvent) => {
    const kind = dragCarries(e.dataTransfer.types, e.dataTransfer.items)
    if (!kind) return
    e.preventDefault()
    setDrop((d) => (d && !d.held && d.kind === kind ? d : { kind }))
  }
  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDrop((d) => (d?.held ? d : null))
  }
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    const { decks, notes, other } = route(Array.from(e.dataTransfer.files))
    if (decks.length > 0) {
      setDrop(null)
      void importDroppedPptx(decks)
    } else if (notes) {
      setDrop(null)
      stashDropped(notes)
        .then(draft.setNotes)
        .catch((err) =>
          notify.error(`Hark couldn't use ${notes.name}`, {
            detail: typeof err === "string" ? err : "Try saving it again, or choose it instead.",
          }),
        )
    } else {
      setDrop({ kind: "other", name: other[0]?.name, held: true })
    }
  }

  const itemProps = (p: Presentation) => ({
    presentation: p,
    selected: p.id === selectedId,
    // As on main, a click stages the first slide in Preview. It also selects
    // the deck for the action bar.
    onSelect: () => {
      setSelectedId(p.id)
      present(p)
    },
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

  const jobShowing = phase === "running" || phase === "failed"
  const empty = items.length === 0 && !jobShowing

  return (
    <div
      className="relative flex min-h-0 flex-auto flex-col"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {drop && <DropOverlay {...drop} onDismiss={() => setDrop(null)} />}

      {empty ? (
        <Suspense fallback={null}>
          <Composer onStartBlank={createAndEdit} onImport={() => void importPptx()} />
        </Suspense>
      ) : (
        <>
          {/* The list keeps room for a row of decks. When the piece is too
              short for that, the bar, header and list scroll together. */}
          <div className="flex min-h-0 flex-auto flex-col overflow-y-auto">
            <Suspense fallback={null}>
              <BuilderBar />
            </Suspense>
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 pb-2">
              <h2 className="mr-auto text-compact font-semibold text-text">Your presentations</h2>
              <Button variant="outline" size="sm" className={PILL} onClick={createAndEdit}>
                <PlusIcon />
                Start blank
              </Button>
              <Button
                variant="outline"
                size="sm"
                className={PILL}
                onClick={() => void importPptx()}
                title="Import a PowerPoint (.pptx) file"
              >
                <FolderOpenIcon />
                Import PowerPoint
              </Button>
              <Pick name="Sort" value={sort} options={SORTS} onPick={setSort} />
              <Pick name="View" value={view} options={VIEWS} onPick={setView} />
            </div>

            {view === "list" || view === "tiles" ? (
              <div className="min-h-32 grow basis-12 overflow-y-auto px-2 pb-2">
                <div
                  className={cn("grid gap-1.5", view === "tiles" ? GRID_COLS.tiles : "grid-cols-1")}
                >
                  {jobShowing && (
                    <Suspense fallback={null}>
                      <JobCard wide />
                    </Suspense>
                  )}
                  {shown.map((p) => (
                    <PresentationRow key={p.id} big={view === "tiles"} {...itemProps(p)} />
                  ))}
                </div>
              </div>
            ) : (
              <div className="min-h-32 grow basis-12 overflow-y-auto px-2 pb-2">
                <div className={cn("grid gap-2", GRID_COLS[view])}>
                  {jobShowing && (
                    <Suspense fallback={null}>
                      <JobCard />
                    </Suspense>
                  )}
                  {shown.map((p) => (
                    <PresentationCard key={p.id} dense={view === "small"} {...itemProps(p)} />
                  ))}
                </div>
              </div>
            )}
          </div>

          {selected && (
            <ActionBar
              presentation={selected}
              onPreview={() => present(selected)}
              onAdd={() => useScheduleStore.getState().addPresentation(selected)}
              onEdit={() =>
                selected.source?.kind === "pptx" ? editInPowerPoint(selected) : edit(selected.id)
              }
            />
          )}
        </>
      )}
    </div>
  )
}

/** A pill that opens a short menu: "Sort: Newest", "View: Medium". */
function Pick<T extends string>({
  name,
  value,
  options,
  onPick,
}: {
  name: string
  value: T
  options: { value: T; label: string }[]
  onPick: (v: T) => void
}) {
  const label = options.find((o) => o.value === value)?.label
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={PILL} title={name}>
          {name}: {label}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.value}
            role="menuitemradio"
            aria-checked={o.value === value}
            onSelect={() => onPick(o.value)}
          >
            <span className="flex-1">{o.label}</span>
            {o.value === value && <CheckIcon />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const DROP_COPY = {
  deck: {
    title: "Drop to import",
    detail: "Hark imports .pptx and .harkpres files",
    foot: "Release to import · Esc to cancel",
  },
  notes: {
    title: "Drop to build from your notes",
    detail: "Hark Builder makes slides from this document",
    foot: "Release to attach · Esc to cancel",
  },
  unknown: {
    title: "Drop a presentation or notes",
    detail: "Hark imports decks and attaches notes to Hark Builder.",
    foot: "Esc to cancel",
  },
  other: {
    title: "Hark can’t use this file",
    detail: "Use .pptx or .harkpres for decks, or .docx, .pdf, .txt, .md or .markdown for notes.",
    foot: "Nothing will be imported · Esc to cancel",
  },
}

/** What a drag over the tab will do, said over the tab. A refusal is amber and names the file. */
function DropOverlay({ kind, name, held, onDismiss }: DropState & { onDismiss: () => void }) {
  const wrong = kind === "other"
  const { title, detail, foot } = DROP_COPY[kind]
  const Icon = wrong ? TriangleAlertIcon : FileTextIcon
  return (
    <div
      role={held ? "alert" : undefined}
      onClick={held ? onDismiss : undefined}
      className={cn(
        "absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed bg-popup/95 px-6 text-center",
        wrong ? "border-warning" : "border-action",
        held ? "cursor-pointer" : "pointer-events-none",
      )}
    >
      <span
        className={cn(
          "flex size-14 items-center justify-center rounded-full [&_svg]:size-6",
          wrong ? "bg-warning/25 text-warning" : "bg-action/20 text-action",
        )}
      >
        <Icon aria-hidden />
      </span>
      <p className="font-display text-2xl leading-[1.1] text-text">{title}</p>
      <p className="max-w-md text-sm text-text-2">{detail}</p>
      {name && (
        <span
          className={cn(
            "rounded-full border px-3 py-1 text-compact",
            wrong ? "border-warning text-warning" : "border-action text-action",
          )}
        >
          {name}
        </span>
      )}
      <p className="absolute inset-x-0 bottom-3 text-compact text-text-2">
        {held ? "Nothing was imported · Esc or click to close" : foot}
      </p>
    </div>
  )
}

/**
 * The selected deck's actions, all plain. A click on the deck already sends
 * it to Preview, so the button here is for a deck the Builder selected, and
 * Build stays the view's one Glacier action.
 */
function ActionBar({
  presentation,
  onPreview,
  onAdd,
  onEdit,
}: {
  presentation: Presentation
  onPreview: () => void
  onAdd: () => void
  onEdit: () => void
}) {
  const n = presentation.slides.length
  return (
    <div
      role="toolbar"
      aria-label={`${presentation.title} actions`}
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline px-3 py-2.5"
    >
      <div className="mr-auto flex min-w-0 flex-col">
        <span className="truncate text-compact font-semibold text-text">{presentation.title}</span>
        <span className="text-2xs text-text-3">
          {n} {n === 1 ? "slide" : "slides"}
        </span>
      </div>
      <Button variant="outline" size="sm" className={PILL} onClick={onAdd}>
        Add to schedule
      </Button>
      <Button variant="outline" size="sm" className={PILL} onClick={onEdit}>
        {presentation.source?.kind === "pptx" ? "Edit in PowerPoint" : "Open in Studio"}
      </Button>
      <Button variant="outline" size="sm" className={PILL} onClick={onPreview} disabled={n === 0}>
        <ArrowUpRightIcon />
        Send first slide to Preview
      </Button>
    </div>
  )
}

interface ItemProps {
  presentation: Presentation
  selected: boolean
  onSelect: () => void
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
        "min-w-0 flex-1 rounded border border-action/60 bg-surface px-1 py-0.5 text-xs text-text outline-none focus-visible:shadow-focus",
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
    () => (first ? flattenForDisplay(first, presentation.master, presentation.size) : null),
    [first, presentation.master, presentation.size],
  )
  return slide ? (
    <ScaledSlideView slide={slide} />
  ) : (
    <div className="flex h-full items-center justify-center text-xs text-text-3">Empty</div>
  )
})

/**
 * A card action. Hidden until the card is hovered, but shown whenever one of
 * the card's buttons has keyboard focus, so tabbing onto it never lands on
 * something invisible.
 */
function CardAction({
  label,
  icon: Icon,
  onClick,
  className,
  selected,
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
  className?: string
  /** On the selected card, which is white in both themes. */
  selected?: boolean
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className={cn(
        "size-5 shrink-0 focus-visible:opacity-100",
        REVEAL_IN_ROW,
        selected && "text-sel-text hover:bg-sel-text/10 hover:text-sel-text",
        className,
      )}
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      <Icon className="size-3" />
    </Button>
  )
}

function Actions({
  isPptx,
  onAdd,
  onEdit,
  onEditPpt,
  onRerender,
  onExport,
  onStartRename,
  onRemove,
  selected,
}: {
  isPptx: boolean
  onAdd: () => void
  onEdit: () => void
  onEditPpt: () => void
  onRerender: () => void
  onExport: () => void
  onStartRename?: () => void
  onRemove: () => void
  selected?: boolean
}) {
  return (
    <>
      {isPptx ? (
        <>
          <CardAction
            label="Edit in PowerPoint"
            icon={PencilIcon}
            onClick={onEditPpt}
            selected={selected}
          />
          <CardAction
            label="Refresh slides from PowerPoint"
            icon={RefreshCwIcon}
            onClick={onRerender}
            selected={selected}
          />
        </>
      ) : (
        // The palette reads as "open the designer", unlike Rename's pencil.
        <CardAction label="Edit slides" icon={PaletteIcon} onClick={onEdit} selected={selected} />
      )}
      <CardAction label="Add to schedule" icon={ListPlusIcon} onClick={onAdd} selected={selected} />
      {onStartRename && (
        <CardAction
          label="Rename"
          icon={PencilLineIcon}
          onClick={onStartRename}
          selected={selected}
        />
      )}
      {!isPptx && (
        <CardAction
          label="Export as .harkpres"
          icon={DownloadIcon}
          onClick={onExport}
          selected={selected}
        />
      )}
      <CardAction
        label="Remove from library"
        icon={Trash2Icon}
        onClick={onRemove}
        selected={selected}
        className="hover:text-warning"
      />
    </>
  )
}

/**
 * Enter does what a click does, from the keyboard. It stops there, so the
 * page's Enter (Take) never also runs and sends the deck on screen.
 */
const selectOnEnter = (onSelect: () => void) => (e: React.KeyboardEvent) => {
  if (e.target !== e.currentTarget || e.key !== "Enter") return
  e.preventDefault()
  onSelect()
}

/** Card for the large, medium and small views. `dense` hides the title bar. */
function PresentationCard({
  presentation,
  selected,
  onSelect,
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
      tabIndex={0}
      aria-current={selected || undefined}
      onDragStart={dragStart(presentation)}
      onClick={onSelect}
      onDoubleClick={onTake}
      onKeyDown={selectOnEnter(onSelect)}
      className={cn(
        "group cursor-pointer rounded-lg p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        selected ? "bg-sel text-sel-text" : "hover:bg-control-hover",
      )}
    >
      <div className="relative aspect-video overflow-hidden rounded-md bg-black">
        <Thumb presentation={presentation} />
        {dense && presentation.slides.length > 0 && (
          <span className="absolute right-1.5 bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white">
            {presentation.slides.length}
          </span>
        )}
      </div>
      {!dense && (
        <div className="flex flex-col px-1 pt-1.5 pb-0.5">
          <div className="flex items-center gap-1">
            <DeckName
              title={presentation.title}
              editing={editing}
              onCommit={onRename}
              onDone={() => setEditing(false)}
              className={cn(
                "flex-1 truncate text-compact font-semibold",
                selected ? "text-sel-text" : "text-text",
              )}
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
              selected={selected}
            />
          </div>
          <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
            {meta(presentation)}
          </span>
        </div>
      )}
    </div>
  )
}

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the title. */
function PresentationRow({
  presentation,
  selected,
  onSelect,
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
      tabIndex={0}
      aria-current={selected || undefined}
      onDragStart={dragStart(presentation)}
      onClick={onSelect}
      onDoubleClick={onTake}
      onKeyDown={selectOnEnter(onSelect)}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 rounded-lg p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        selected ? "bg-sel text-sel-text" : "hover:bg-control-hover",
      )}
    >
      <div
        className={cn(
          "shrink-0 overflow-hidden rounded-md bg-black",
          big ? "h-14 w-24" : "h-9 w-16",
        )}
      >
        <Thumb presentation={presentation} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <DeckName
          title={presentation.title}
          editing={editing}
          onCommit={onRename}
          onDone={() => setEditing(false)}
          className={cn(
            "truncate text-compact font-semibold",
            selected ? "text-sel-text" : "text-text",
          )}
        />
        <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
          {meta(presentation)}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Actions
          selected={selected}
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
