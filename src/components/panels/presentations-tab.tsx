import { memo, useEffect, useMemo, useState } from "react"
import {
  EyeIcon,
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
import { loadLater } from "@/components/load-later"
import { Button } from "@/components/ui/button"
import { CardName } from "@/components/ui/rename-field"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn, REVEAL_IN_ROW, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { inUse } from "@/engine/in-use"
import { wayBack } from "@/engine/key-focus"
import { notify } from "@/engine/notify"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { draft } from "@/engine/ai-deck/draft"
import { dragCarries, route, stashDropped, type DropKind } from "@/engine/ai-deck/drop"
import { useJobStore } from "@/engine/ai-deck/job-store"
import { usePresentations } from "@/hooks/use-presentations"
import { addDeck } from "@/search/actions"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions } from "@/stores"
import type { Presentation } from "@/types"
import { rowButtonProps, rowProps, useRowRename } from "./library-rows"
import { RemoveAsk, type Removal } from "./remove-ask"
import { RowList } from "./row-list"

// The Hark Builder's parts load the first time the Slides tab shows them, so
// the main window doesn't carry them for operators who never open it.
const Composer = loadLater(() =>
  import("@/components/panels/builder/composer").then((m) => m.Composer),
)
const BuilderBar = loadLater(() =>
  import("@/components/panels/builder/builder-bar").then((m) => m.BuilderBar),
)
const JobCard = loadLater(() =>
  import("@/components/panels/builder/job-card").then((m) => m.JobCard),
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
  const { items, present, createAndEdit, edit, importPptx, importDroppedPptx, editInPowerPoint } =
    usePresentations()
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
        <Composer onStartBlank={createAndEdit} onImport={() => void importPptx()} />
      ) : (
        <>
          {/* The list keeps room for a row of decks. When the piece is too
              short for that, the bar, header and list scroll together. */}
          <div className="flex min-h-0 flex-auto flex-col overflow-y-auto">
            <BuilderBar />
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

            <DeckList
              shown={shown}
              view={view}
              selectedId={selectedId}
              onSelect={setSelectedId}
              jobShowing={jobShowing}
            />
          </div>

          {selected && (
            <ActionBar
              presentation={selected}
              onPreview={() => present(selected)}
              onAdd={() => addDeck(selected)}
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

/** What can be done to a deck. One object for the whole list, so a card only redraws for itself. */
interface DeckActs {
  /** Pick it, and put its first slide in Preview. */
  cue: (deck: Presentation) => void
  show: (deck: Presentation) => void
  add: (deck: Presentation) => void
  /** Open it in the Studio, or in PowerPoint for a deck that came from there. */
  edit: (deck: Presentation) => void
  /** Draw a PowerPoint deck's slides again. */
  refresh: (deck: Presentation) => void
  exportDeck: (deck: Presentation) => void
  /** Turn the name into a field. */
  startRename: (deck: Presentation, row: HTMLElement) => void
  rename: (deck: Presentation, title: string) => void
  endRename: (byKey: boolean) => void
  remove: (deck: Presentation, row: HTMLElement) => void
}

interface DeckAction {
  label: string
  icon: LucideIcon
  run: (deck: Presentation, row: HTMLElement) => void
}

const REMOVE = "Remove from library"

/** What a card's buttons and its menu both offer. Remove is last. */
function deckActions(deck: Presentation, acts: DeckActs): DeckAction[] {
  const isPptx = deck.source?.kind === "pptx"
  return [
    ...(isPptx
      ? [
          { label: "Edit in PowerPoint", icon: PencilIcon, run: acts.edit },
          { label: "Refresh slides from PowerPoint", icon: RefreshCwIcon, run: acts.refresh },
        ]
      : // The palette reads as "open the designer", unlike Rename's pencil.
        [{ label: "Edit slides", icon: PaletteIcon, run: acts.edit }]),
    { label: "Add to schedule", icon: ListPlusIcon, run: acts.add },
    { label: "Rename", icon: PencilLineIcon, run: acts.startRename },
    ...(isPptx ? [] : [{ label: "Export as .harkpres", icon: DownloadIcon, run: acts.exportDeck }]),
    { label: REMOVE, icon: Trash2Icon, run: acts.remove },
  ]
}

/** The decks as cards, or as rows for the list and tiles views, after the card of a job in hand. */
function DeckList({
  shown,
  view,
  selectedId,
  onSelect,
  jobShowing,
}: {
  shown: Presentation[]
  view: PresView
  selectedId: string | null
  /** A state setter, so it is always the same function. */
  onSelect: (id: string) => void
  jobShowing: boolean
}) {
  const { present, remove, edit, editInPowerPoint, rerender, exportDeck } = usePresentations()
  const [removal, setRemoval] = useState<Removal | null>(null)
  const { renaming, startRename, endRename } = useRowRename()

  // Made once, so the cards that didn't change aren't drawn again.
  const [acts] = useState<DeckActs>(() => ({
    cue: (deck) => {
      onSelect(deck.id)
      present(deck)
    },
    show: (deck) => {
      present(deck)
      scheduleActions.commitLive()
    },
    add: addDeck,
    edit: (deck) => (deck.source?.kind === "pptx" ? editInPowerPoint(deck) : edit(deck.id)),
    refresh: (deck) => void rerender(deck),
    exportDeck,
    startRename: (deck, row) => startRename(deck.id, row),
    rename: (deck, title) => usePresentationStore.getState().renameDeck(deck.id, title),
    endRename,
    remove: (deck, row) => {
      const used = inUse(
        (i) => i.kind === "presentation" && i.presentationId === deck.id,
        deck.source?.kind === "pptx",
      )
      setRemoval({
        name: deck.title,
        body: `${used} You can't undo this.`.trimStart(),
        remove: () => void remove(deck.id),
        back: wayBack(row),
      })
    },
  }))

  const menu = (id: string, row: HTMLElement) => {
    const deck = shown.find((d) => d.id === id)
    if (!deck) return null
    const entries = deckActions(deck, acts).map(({ label, icon, run }) => ({
      label,
      icon,
      onSelect: () => run(deck, row),
    }))
    return {
      title: deck.title,
      spec: [
        {
          label: "Send to Preview",
          icon: EyeIcon,
          disabled: deck.slides.length === 0,
          onSelect: () => acts.cue(deck),
        },
        ...entries.slice(0, -1),
        "separator" as const,
        ...entries.slice(-1),
      ],
    }
  }

  const rows = view === "list" || view === "tiles"
  return (
    <div className="min-h-32 grow basis-12 overflow-y-auto px-2 pb-2">
      <RowList
        ids={shown.map((d) => d.id)}
        picked={selectedId}
        grid={view !== "list"}
        menu={menu}
        className={cn(
          "grid",
          rows ? "gap-1.5" : "gap-2",
          view === "list" ? "grid-cols-1" : GRID_COLS[view],
        )}
      >
        {(stop) => (
          <>
            {jobShowing && <JobCard wide={rows} />}
            {shown.map((deck) => {
              const item = {
                deck,
                acts,
                selected: deck.id === selectedId,
                renaming: deck.id === renaming,
                tabStop: deck.id === stop,
              }
              return rows ? (
                <DeckRow key={deck.id} big={view === "tiles"} {...item} />
              ) : (
                <DeckCard key={deck.id} dense={view === "small"} {...item} />
              )
            })}
          </>
        )}
      </RowList>
      <RemoveAsk removal={removal} onClose={() => setRemoval(null)} />
    </div>
  )
}

interface DeckProps {
  deck: Presentation
  acts: DeckActs
  selected: boolean
  /** Its name is a field now. */
  renaming: boolean
  /** The one deck Tab goes to. */
  tabStop: boolean
}

/** What a card and a row have in common: how the deck is dragged, clicked and reached. */
const deckProps = ({ deck, acts, selected, tabStop }: DeckProps) => ({
  ...rowProps({
    id: deck.id,
    name: deck.title,
    tabStop,
    drag: { kind: "presentation", id: deck.id },
    cue: () => acts.cue(deck),
    show: () => acts.show(deck),
  }),
  "aria-current": selected || undefined,
})

const Thumb = memo(function Thumb({ deck }: { deck: Presentation }) {
  const first = deck.slides[0]
  // ScaledSlideView is memoized, so a stable flattened slide keeps it from repainting.
  const slide = useMemo(
    () => (first ? flattenForDisplay(first, deck.master, deck.size) : null),
    [first, deck.master, deck.size],
  )
  return slide ? (
    <ScaledSlideView slide={slide} videos="still" className={SKIP_OUT_OF_VIEW} />
  ) : (
    <div className="flex h-full items-center justify-center text-xs text-text-3">Empty</div>
  )
})

/**
 * A deck's buttons. Hidden until the card is hovered, but shown whenever one
 * of them has keyboard focus, so tabbing onto one never lands on something
 * invisible.
 */
function DeckButtons({ deck, acts, selected, tabStop }: DeckProps) {
  return deckActions(deck, acts).map(({ label, icon: Icon, run }) => (
    <Button
      key={label}
      variant="ghost"
      size="icon-xs"
      className={cn(
        // Pressed over 36 px of height, in the space around it.
        "relative size-5 shrink-0 after:absolute after:-inset-x-0.5 after:-inset-y-2 focus-visible:opacity-100",
        REVEAL_IN_ROW,
        // The selected card is white in both themes.
        selected && "text-sel-text hover:bg-sel-text/10 hover:text-sel-text",
        label === REMOVE && "hover:text-warning",
      )}
      title={label}
      aria-label={label}
      {...rowButtonProps(tabStop, (row) => run(deck, row))}
    >
      <Icon className="size-3" />
    </Button>
  ))
}

/** Card for the large, medium and small views. `dense` shows the slide count and no title bar. */
const DeckCard = memo(function DeckCard({ dense, ...props }: DeckProps & { dense?: boolean }) {
  const { deck, acts, selected, renaming } = props
  const name = (className?: string) => (
    <CardName
      name={deck.title}
      editing={renaming}
      onRename={(title) => acts.rename(deck, title)}
      onDone={acts.endRename}
      className={className}
    />
  )
  return (
    <div
      {...deckProps(props)}
      className={cn(
        "group cursor-pointer rounded-lg p-1.5 transition-colors outline-none focus-visible:shadow-focus",
        selected ? "bg-sel text-sel-text" : "hover:bg-control-hover",
      )}
    >
      <div className="relative aspect-video overflow-hidden rounded-md bg-black">
        <Thumb deck={deck} />
        {dense && deck.slides.length > 0 && (
          <span className="absolute right-1.5 bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white">
            {deck.slides.length}
          </span>
        )}
        {/* No title bar here, so the name is changed over the picture. */}
        {dense && renaming && (
          <div className="absolute inset-x-1 bottom-1 flex">{name("text-2xs")}</div>
        )}
      </div>
      {!dense && (
        <div className="flex flex-col px-1 pt-1.5 pb-0.5">
          <div className="flex items-center gap-1">
            {name(
              cn(
                "flex-1 truncate text-compact font-semibold",
                selected ? "text-sel-text" : "text-text",
              ),
            )}
            <DeckButtons {...props} />
          </div>
          <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
            {meta(deck)}
          </span>
        </div>
      )}
    </div>
  )
})

/** Row for the list and tiles views. Tiles use a larger thumbnail beside the title. */
const DeckRow = memo(function DeckRow({ big, ...props }: DeckProps & { big?: boolean }) {
  const { deck, acts, selected, renaming } = props
  return (
    <div
      {...deckProps(props)}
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
        <Thumb deck={deck} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <CardName
          name={deck.title}
          editing={renaming}
          onRename={(title) => acts.rename(deck, title)}
          onDone={acts.endRename}
          className={cn(
            "truncate text-compact font-semibold",
            selected ? "text-sel-text" : "text-text",
          )}
        />
        <span className={cn("truncate text-2xs", selected ? "text-sel-muted" : "text-text-3")}>
          {meta(deck)}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <DeckButtons {...props} />
      </div>
    </div>
  )
})
