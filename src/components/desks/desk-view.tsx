import { Activity, memo, type ReactElement, useState } from "react"
import { GripVerticalIcon, LayoutGridIcon, Trash2Icon } from "lucide-react"
import { DetectionsPanel } from "@/components/panels/detections-panel"
import { PreviewPanel } from "@/components/panels/preview-panel"
import { ProgramPanel } from "@/components/panels/program-panel"
import { CaptionsPiece } from "@/components/panels/captions-piece"
import { SchedulePanel } from "@/components/panels/schedule-panel"
import { SlideStrip } from "@/components/panels/slide-strip"
import { SearchPiece } from "@/components/search/search-piece"
import { SummaryPiece } from "@/components/sermon/summary-piece"
import { TimerPiece } from "@/components/sermon/timer-piece"
import { TranscriptPanel } from "@/components/panels/transcript-panel"
import { Button } from "@/components/ui/button"
import { PIECE_SHELL } from "@/components/ui/piece"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  ASK_BEFORE_REMOVING,
  COLS,
  type Edges,
  fits,
  type Layout,
  PIECE_NAME,
  PIECES,
  type PieceId,
  piecesOn,
  type Rect,
  ROWS,
  sameRect,
  shift,
} from "@/desks/model"
import { changeEdit } from "@/desks/focus"
import { isDragging, setDragCancel } from "@/desks/drag"
import { say } from "@/desks/said"
import { activeDesk, desks, shownLayout, useDesks } from "@/desks/store"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { ErrorBoundary } from "@/components/error-boundary"
import { cn } from "@/lib/utils"
import { StudioConfirm } from "@/components/ui/confirm"
import { Said } from "./said"

// One element per piece for the life of the window. React skips an element it
// has already rendered, so moving a piece or switching desks never re-renders
// what is inside it.
const CONTENT: Record<PieceId, ReactElement> = {
  schedule: <SchedulePanel />,
  transcript: <TranscriptPanel />,
  preview: <PreviewPanel />,
  program: <ProgramPanel />,
  search: <SearchPiece />,
  slides: <SlideStrip />,
  heard: <DetectionsPanel />,
  summary: <SummaryPiece />,
  timer: <TimerPiece />,
  captions: <CaptionsPiece />,
}

/**
 * The desk grid is 12 by 12, but the tracks are sized to the Figma Live screen.
 * At 1440x900 the side columns are 294 wide and the middle 800, and the rows
 * put the captions strip at 78 and the search strip at 122 tall.
 *
 * The side columns hold 294 from the design size up and shrink with the window
 * below it. The middle takes the rest. Rows 0-1 and 6-7 stay strip height and
 * the other rows share what is left, in the design's proportions.
 */
const SIDE = "min(91.3333px, calc((100% - 110px) * 0.0703647))"
const GRID_COLUMNS = `repeat(3, ${SIDE}) repeat(6, minmax(0, 1fr)) repeat(3, ${SIDE})`
const GRID_ROWS = "34px 34px repeat(4, minmax(0, 74fr)) 55.5px 55.5px repeat(4, minmax(0, 52.25fr))"
/** The gap between cells, in px. The drag maths reads the same number. */
const GAP = 10
const GRID_STYLE = { gap: GAP, gridTemplateColumns: GRID_COLUMNS, gridTemplateRows: GRID_ROWS }

function area(r: Rect) {
  return { gridColumn: `${r.x + 1} / span ${r.w}`, gridRow: `${r.y + 1} / span ${r.h}` }
}

/**
 * The work area under the top bar. Every piece stays mounted. Pieces that are
 * not on this desk sit in a hidden Activity, so a search, a scroll or a timer
 * carries over when you switch desks and come back.
 */
export function DeskView() {
  const layout = useDesks(shownLayout)
  const editing = useDesks((s) => s.edit !== null)
  const empty = piecesOn(layout).length === 0
  const discarding = useDesks((s) => s.edit?.discarding === true)

  return (
    <main
      aria-label="Desk"
      data-slot="desk"
      // WebKitGTK draws scroll bars over everything in the window, a dialog too,
      // so the desk's go clear while one is open. Every piece inherits this.
      // A drag begun in a gap marks no words. What was heard can still be copied.
      className="relative min-h-0 overflow-auto px-4 pt-2.5 pb-4 select-none modal-open:[scrollbar-color:transparent_transparent]"
    >
      {/* Below this the pieces stop shrinking and the desk scrolls instead.
          494 px is the height the desk gets in the 1024x600 minimum window. */}
      <div
        className={cn(
          "relative h-full min-h-123.5 min-w-240 rounded-lg",
          editing && "outline-2 outline-offset-4 outline-action outline-dashed",
        )}
      >
        <div
          inert={editing}
          style={GRID_STYLE}
          className={cn("grid h-full", editing && "opacity-40")}
        >
          {PIECES.map((id) => (
            <Piece key={id} id={id} rect={layout[id]} />
          ))}
        </div>
        {empty && <EmptyDesk editing={editing} />}
        {editing && <EditLayer layout={layout} />}
      </div>
      <StudioConfirm
        open={discarding}
        title="Discard your changes to this desk?"
        body="The desk goes back to how it was before you started editing."
        onCancel={desks.keepEditing}
      >
        <Button data-autofocus variant="ghost" onClick={desks.keepEditing}>
          Keep editing
        </Button>
        <Button variant="outline" onClick={() => changeEdit(desks.cancelEdit)}>
          Discard
        </Button>
      </StudioConfirm>
      <Said />
    </main>
  )
}

/**
 * The piece that last held focus, until focus moved to something else. A piece
 * that crashes takes its focused control with it, and this says it had focus.
 */
let focusedPiece: PieceId | null = null

/** Only a piece whose spot changed renders again. */
const Piece = memo(
  function Piece({ id, rect }: { id: PieceId; rect: Rect | undefined }) {
    return (
      <Activity mode={rect ? "visible" : "hidden"}>
        <section
          aria-label={PIECE_NAME[id]}
          data-piece={id}
          style={rect && area(rect)}
          className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] [container:piece/size]"
          onFocus={() => void (focusedPiece = id)}
          onBlur={(e) => {
            // A control that leaves the page sends no related target, so the
            // piece stays marked until a crash or another focus change.
            if (e.relatedTarget && focusedPiece === id) focusedPiece = null
          }}
        >
          <ErrorBoundary fallback={(_, __, retry) => <PieceCrash id={id} retry={retry} />}>
            {CONTENT[id]}
          </ErrorBoundary>
        </section>
      </Activity>
    )
  },
  (a, b) => a.id === b.id && sameRect(a.rect, b.rect),
)

/** One piece failed to render. The rest of the desk and the top bar keep working. */
function PieceCrash({ id, retry }: { id: PieceId; retry: () => void }) {
  // If the crash took focus with it, Try again gets it, so focus does not drop
  // to the page where Space is Take. It keeps Space and Enter, as after Tab.
  const home = (el: HTMLButtonElement | null) => {
    if (!el || focusedPiece !== id) return
    const active = document.activeElement
    if (active && active !== document.body) return
    keepFocus(el, true)
  }
  return (
    <div role="alert" className={cn(PIECE_SHELL, "items-start justify-center")}>
      <p className="text-sm font-semibold text-warning">{PIECE_NAME[id]} stopped working.</p>
      <Button ref={home} variant="secondary" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  )
}

function EmptyDesk({ editing }: { editing: boolean }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
      <LayoutGridIcon aria-hidden className="size-8 text-on-canvas-muted" />
      <p className="font-display text-2xl font-semibold text-on-canvas">No pieces yet</p>
      {editing ? (
        <p className="text-sm text-on-canvas-muted">Use Add piece at the top to start.</p>
      ) : (
        <Button
          variant="secondary"
          // This button goes away, so focus moves to Add piece, where the next step is.
          onClick={() => changeEdit(desks.startEdit, "[data-add-piece]")}
        >
          Edit layout
        </Button>
      )}
    </div>
  )
}

/** A move or resize in progress, in whole cells. */
interface Drag {
  id: PieceId
  edges?: Edges
  /** Where the piece would land if dropped now. */
  to: Rect
  ok: boolean
}

/** A drag cannot outlive the edit layer, so Esc never reaches a drag that is gone. */
function dropDragOnLeave(el: HTMLElement | null) {
  if (el) return () => setDragCancel(null)
}

/**
 * Handles over each piece while editing: drag the bar to move, pull an edge
 * or the corner to resize, or use the arrow keys on the bar. A drop that
 * would leave the grid or cover another piece goes back where it was.
 */
function EditLayer({ layout }: { layout: Layout }) {
  const [drag, setDrag] = useState<Drag | null>(null)

  function begin(e: React.PointerEvent, id: PieceId, edges?: Edges) {
    const grid = (e.currentTarget as HTMLElement).closest("[data-edit-layer]")
    // A second pointer would overwrite the cancel slot of the drag under way.
    if (e.button !== 0 || !grid || isDragging()) return
    e.preventDefault()
    const start = layout[id]!
    const box = grid.getBoundingClientRect()
    const style = getComputedStyle(grid)
    const toCol = cellsAlong(style.gridTemplateColumns, box.width, COLS)
    const toRow = cellsAlong(style.gridTemplateRows, box.height, ROWS)
    const sx = toCol(e.clientX - box.left)
    const sy = toRow(e.clientY - box.top)
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let last = start

    const move = (ev: PointerEvent) => {
      const to = shift(
        start,
        Math.round(toCol(ev.clientX - box.left) - sx),
        Math.round(toRow(ev.clientY - box.top) - sy),
        edges,
      )
      if (sameRect(to, last)) return
      last = to
      setDrag({ id, edges, to, ok: fits(layout, id, to) })
    }
    const stop = () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", end)
      el.removeEventListener("pointercancel", end)
      setDragCancel(null)
      setDrag(null)
    }
    const end = (ev: PointerEvent) => {
      stop()
      if (ev.type === "pointerup" && last !== start) {
        say(
          desks.place(id, last)
            ? `${PIECE_NAME[id]} placed`
            : `No room there. ${PIECE_NAME[id]} went back.`,
        )
      }
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", end)
    el.addEventListener("pointercancel", end)
    // Esc puts the piece back and keeps the edit open.
    setDragCancel(() => {
      stop()
      if (last !== start) say(`${PIECE_NAME[id]} went back`)
    })
    setDrag({ id, edges, to: start, ok: true })
  }

  function nudge(e: React.KeyboardEvent, id: PieceId) {
    const d = ARROWS[e.key]
    if (!d) return
    e.preventDefault()
    const r = layout[id]!
    const to = e.shiftKey
      ? shift(r, d[0], d[1], { right: true, bottom: true })
      : shift(r, d[0], d[1])
    if (sameRect(to, r)) {
      // Shift with left or up pulls the far edge in, which only the minimum size stops.
      const shrinking = e.shiftKey && (d[0] < 0 || d[1] < 0)
      say(`${PIECE_NAME[id]} ${shrinking ? "is as small as it goes" : "is at the edge"}`)
      return
    }
    say(
      desks.place(id, to)
        ? `${PIECE_NAME[id]}: column ${to.x + 1}, row ${to.y + 1}, ${to.w} wide, ${to.h} high`
        : `No room there for ${PIECE_NAME[id]}`,
    )
  }

  return (
    <div
      ref={dropDragOnLeave}
      data-edit-layer
      style={GRID_STYLE}
      className={"absolute inset-0 grid"}
    >
      {piecesOn(layout).map((id) => (
        <PieceHandles
          key={id}
          id={id}
          rect={layout[id]!}
          lifted={drag?.id === id}
          onBegin={begin}
          onKey={nudge}
        />
      ))}
      {drag && <Ghost drag={drag} />}
      <p
        aria-hidden
        className="pointer-events-none absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-action px-4 py-1.5 text-compact font-semibold whitespace-nowrap text-on-action shadow-lg"
      >
        Drag to move · pull an edge to resize · Esc cancels a drag or leaves
      </p>
    </div>
  )
}

/**
 * Turns a distance into the grid into cells, counting each track with the gap
 * after it, so a drag snaps to the lines the pieces sit on even where the
 * tracks differ in size. Where the browser gives no track sizes (jsdom), every
 * cell is the same size.
 */
function cellsAlong(tracks: string, size: number, count: number): (px: number) => number {
  const sizes = tracks.split(" ").map(parseFloat)
  if (sizes.length !== count || sizes.some((n) => !Number.isFinite(n))) {
    const cell = (size + GAP) / count
    return (px) => px / cell
  }
  return (px) => {
    let at = 0
    for (let i = 0; i < count; i++) {
      const span = sizes[i]! + GAP
      if (px < at + span || i === count - 1) return i + (px - at) / span
      at += span
    }
    return count
  }
}

const ARROWS: Record<string, [number, number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/** Edges a pointer can pull, as strips along each side, plus the corner. */
const EDGES: { edges: Edges; className: string; label: string }[] = [
  { edges: { left: true }, className: "inset-y-3 -left-1.5 w-3 cursor-ew-resize", label: "left" },
  {
    edges: { right: true },
    className: "inset-y-3 -right-1.5 w-3 cursor-ew-resize",
    label: "right",
  },
  { edges: { top: true }, className: "inset-x-3 -top-1.5 h-3 cursor-ns-resize", label: "top" },
  {
    edges: { bottom: true },
    className: "inset-x-3 -bottom-1.5 h-3 cursor-ns-resize",
    label: "bottom",
  },
]

function PieceHandles({
  id,
  rect,
  lifted,
  onBegin,
  onKey,
}: {
  id: PieceId
  rect: Rect
  lifted: boolean
  onBegin: (e: React.PointerEvent, id: PieceId, edges?: Edges) => void
  onKey: (e: React.KeyboardEvent, id: PieceId) => void
}) {
  const name = PIECE_NAME[id]
  return (
    <div
      data-handles={id}
      style={area(rect)}
      className={cn(
        "relative z-10 rounded-lg border border-control-line bg-ink/40",
        lifted && "border-action",
      )}
    >
      <div className="flex items-center gap-1 p-2">
        <button
          type="button"
          data-grip={id}
          aria-label={`Move ${name}`}
          aria-description="Arrow keys move it. Shift and the arrow keys resize it."
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          onPointerDown={(e) => onBegin(e, id)}
          onKeyDown={(e) => onKey(e, id)}
          className="flex h-9 min-w-0 flex-1 cursor-grab touch-none items-center gap-2 rounded-full bg-control px-3 text-left text-text outline-none focus-visible:shadow-focus active:cursor-grabbing"
        >
          <GripVerticalIcon aria-hidden className="size-4 shrink-0 text-text-2" />
          <span className="truncate font-display text-lg font-semibold">{name}</span>
        </button>
        <RemoveButton id={id} />
      </div>
      {EDGES.map(({ edges, className, label }) => (
        <div
          key={label}
          aria-hidden
          onPointerDown={(e) => onBegin(e, id, edges)}
          className={cn("absolute touch-none", className)}
        />
      ))}
      <div
        aria-hidden
        onPointerDown={(e) => onBegin(e, id, { right: true, bottom: true })}
        className="absolute -right-2 -bottom-2 grid size-7 cursor-nwse-resize touch-none place-items-center rounded-full border border-control-line bg-ink"
      >
        <span className="h-0.5 w-3 -rotate-45 rounded-full bg-text-2" />
      </div>
    </div>
  )
}

/**
 * Take a piece off and put focus on the handle of the piece after it, or
 * before it when it was last, so the keyboard keeps its place. With no piece
 * left it goes to Add piece, not the page, where the next Enter would Take.
 * If Remove had Space and Enter, that handle keeps them too.
 */
function removePiece(id: PieceId) {
  const held = focusHoldsKeys()
  const order = piecesOn(desks.get().edit?.draft ?? {})
  const i = order.indexOf(id)
  const neighbour = order[i + 1] ?? order[i - 1]
  desks.removePiece(id)
  requestAnimationFrame(() => {
    const next =
      (neighbour &&
        document.querySelector<HTMLElement>(`[data-edit-layer] [data-grip="${neighbour}"]`)) ||
      document.querySelector<HTMLElement>("[data-add-piece]")
    if (next) keepFocus(next, held)
  })
}

/** Remove a piece. Preview and On screen ask first, since the operator goes by them. */
function RemoveButton({ id }: { id: PieceId }) {
  const name = PIECE_NAME[id]
  const deskName = useDesks((s) => activeDesk(s).name)
  const trigger = (
    <Button
      variant="secondary"
      size="icon-sm"
      aria-label={`Remove ${name}`}
      onClick={ASK_BEFORE_REMOVING.has(id) ? undefined : () => removePiece(id)}
    >
      <Trash2Icon />
    </Button>
  )
  if (!ASK_BEFORE_REMOVING.has(id)) return trigger

  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <p className="font-semibold">
          Remove {name} from {deskName}?
        </p>
        <p className="text-text-2">
          {id === "preview"
            ? "You won't see what's next on this desk, but Enter and Space still put it on screen."
            : "The main screen keeps showing it. You just won't see it on this desk."}{" "}
          Undo brings it back.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <PopoverClose asChild>
            <Button variant="outline" size="sm">
              Keep
            </Button>
          </PopoverClose>
          <Button variant="secondary" size="sm" onClick={() => removePiece(id)}>
            <Trash2Icon />
            Remove
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Ghost({ drag }: { drag: Drag }) {
  const name = PIECE_NAME[drag.id]
  return (
    <div
      aria-hidden
      style={area(drag.to)}
      className={cn(
        "pointer-events-none z-20 grid place-items-center rounded-lg border-2 border-dashed p-3 text-center text-sm font-semibold",
        drag.ok
          ? "border-action bg-action/15 text-on-canvas"
          : "border-warning bg-warning/15 text-warning",
      )}
    >
      {drag.ok
        ? `Release to ${drag.edges ? "resize" : "place"} ${name}`
        : `No room here. ${name} goes back.`}
    </div>
  )
}
