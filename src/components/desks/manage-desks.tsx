import { useRef, useState } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  GripVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { type Desk, shortcutFor } from "@/desks/model"
import { holdSaid } from "@/desks/said"
import { desks, NAME_MAX, useDesks } from "@/desks/store"
import { cn } from "@/lib/utils"
import { Said } from "./said"
import { DeskKey, DeskThumb } from "./thumb"

/** How near the list's top or bottom edge a drag scrolls it, in px. */
const DRAG_EDGE = 32
/** How far a drag scrolls the list each frame, in px. */
const DRAG_STEP = 8

/** Rename, reorder, duplicate and delete desks. The order sets the ⌥ keys. */
export function ManageDesksDialog({
  open,
  onOpenChange,
  onNew,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onNew: () => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  const all = useDesks((s) => s.desks)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null)
  const listRef = useRef<HTMLOListElement>(null)

  /**
   * Drag a row by its grip. The drop line shows where it will go. Near the
   * list's top or bottom edge the list scrolls, so a far row can be reached.
   */
  function beginDrag(e: React.PointerEvent, id: string) {
    const list = listRef.current
    if (e.button !== 0 || !list) return
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    // Row middles from the top of the list's content, so a scroll does not move them.
    const top = list.getBoundingClientRect().top - list.scrollTop
    const mids = [...list.querySelectorAll<HTMLElement>("[data-desk-row]")].map((r) => {
      const b = r.getBoundingClientRect()
      return b.top + b.height / 2 - top
    })
    const from = all.findIndex((d) => d.id === id)
    let to = from
    let y = e.clientY
    let frame = 0
    const place = () => {
      const at = y - list.getBoundingClientRect().top + list.scrollTop
      const below = mids.filter((m) => at > m).length
      // Past its own row, a row lands one slot earlier, since it leaves its old place.
      const next = below > from ? below - 1 : below
      if (next === to) return
      to = next
      setDrag({ id, to })
    }
    // One step a frame while the pointer is in an edge band and the list can go further.
    const scroll = () => {
      frame = 0
      const box = list.getBoundingClientRect()
      const way = y < box.top + DRAG_EDGE ? -1 : y > box.bottom - DRAG_EDGE ? 1 : 0
      const before = list.scrollTop
      if (way) list.scrollTop = before + way * DRAG_STEP
      if (list.scrollTop === before) return
      place()
      frame = requestAnimationFrame(scroll)
    }
    const move = (ev: PointerEvent) => {
      y = ev.clientY
      place()
      if (!frame) frame = requestAnimationFrame(scroll)
    }
    const end = (ev: PointerEvent) => {
      cancelAnimationFrame(frame)
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", end)
      el.removeEventListener("pointercancel", end)
      setDrag(null)
      if (ev.type === "pointerup" && to !== from) desks.reorder(id, to)
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", end)
    el.addEventListener("pointercancel", end)
    setDrag({ id, to })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setRenaming(null)
        setConfirming(null)
        onOpenChange(o)
      }}
    >
      <DialogContent
        className="gap-5 sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        // Esc first backs out of a rename or a delete question, then closes.
        // Focus goes back to that row's ··· button.
        onEscapeKeyDown={(e) => {
          const id = renaming ?? confirming
          if (id) {
            e.preventDefault()
            setRenaming(null)
            setConfirming(null)
            focusMore(listRef.current, id)
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-display text-2xl font-semibold">Manage desks</DialogTitle>
          <DialogDescription className="text-text-2">
            Drag to reorder. The order sets the shortcut.
          </DialogDescription>
        </DialogHeader>

        <ol ref={listRef} className="-mx-1 grid max-h-[50vh] gap-2 overflow-y-auto px-1 py-1">
          {all.map((desk, i) => (
            <DeskRow
              key={desk.id}
              desk={desk}
              index={i}
              count={all.length}
              renaming={renaming === desk.id}
              confirming={confirming === desk.id}
              dragging={drag?.id === desk.id}
              dropBefore={drag !== null && drag.id !== desk.id && dropIndex(all, drag) === i}
              onRename={(on) => setRenaming(on ? desk.id : null)}
              onConfirm={(on) => setConfirming(on ? desk.id : null)}
              onGrip={beginDrag}
            />
          ))}
          {drag !== null && dropIndex(all, drag) === all.length && (
            <li aria-hidden className="h-0.5 rounded-full bg-action" />
          )}
        </ol>

        <p className="text-sm text-text-2">
          Rename, duplicate and delete are under ···. Deleting asks first, and the last desk can not
          be deleted.
        </p>

        <div className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
              onNew()
            }}
          >
            <PlusIcon />
            New desk
          </Button>
          <Button onClick={() => onOpenChange(false)}>
            <CheckIcon />
            Done
          </Button>
        </div>
        {/* The desk behind is hidden from readers while this is open, so it says moves here. */}
        <Said />
      </DialogContent>
    </Dialog>
  )
}

/** Focus a row's ··· button once the row has drawn again. */
function focusMore(list: HTMLElement | null, id: string) {
  requestAnimationFrame(() => {
    for (const row of list?.querySelectorAll<HTMLElement>("[data-desk-row]") ?? []) {
      if (row.dataset.deskRow === id) row.querySelector<HTMLElement>("[data-more]")?.focus()
    }
  })
}

/** Which row the drop line sits above, counting the dragged row as gone. */
function dropIndex(all: Desk[], drag: { id: string; to: number }): number {
  const from = all.findIndex((d) => d.id === drag.id)
  return drag.to >= from ? drag.to + 1 : drag.to
}

function DeskRow({
  desk,
  index,
  count,
  renaming,
  confirming,
  dragging,
  dropBefore,
  onRename,
  onConfirm,
  onGrip,
}: {
  desk: Desk
  index: number
  count: number
  renaming: boolean
  confirming: boolean
  dragging: boolean
  dropBefore: boolean
  onRename: (on: boolean) => void
  onConfirm: (on: boolean) => void
  onGrip: (e: React.PointerEvent, id: string) => void
}) {
  const last = count <= 1
  const rowRef = useRef<HTMLLIElement>(null)
  // The open menu keeps focus inside it, then hands it back to its trigger as
  // it closes. A name field focused before then would blur and save at once,
  // so after Rename in the menu the field takes focus once the menu is gone.
  const [fromMenu, setFromMenu] = useState(false)
  // A move says where the desk went, which a screen reader would not hear
  // while the menu hides the rest of the dialog. The move runs on select, and
  // what it says waits until the menu has closed. Focus then goes back to the
  // row's ··· button, wherever the row is now.
  const moved = useRef<(() => void) | null>(null)

  return (
    <li ref={rowRef} data-desk-row={desk.id} className="relative">
      {dropBefore && (
        <span aria-hidden className="absolute inset-x-0 -top-1.5 h-0.5 rounded-full bg-action" />
      )}
      <div
        className={cn(
          "flex min-h-15 items-center gap-3 rounded-2xl bg-control py-2 pr-2 pl-1",
          dragging && "opacity-50",
        )}
      >
        <button
          type="button"
          data-grip
          aria-label={`Move ${desk.name}`}
          aria-description="Up and down arrows move it in the order."
          onPointerDown={(e) => onGrip(e, desk.id)}
          onKeyDown={(e) => {
            const d = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0
            if (!d) return
            e.preventDefault()
            const grip = e.currentTarget
            desks.reorder(desk.id, index + d)
            // The row may have moved, which can drop focus. Keep it on the grip.
            requestAnimationFrame(() => grip.focus())
          }}
          className="grid h-10 w-7 cursor-grab touch-none place-items-center rounded-full text-text-2 outline-none focus-visible:shadow-focus active:cursor-grabbing"
        >
          <GripVerticalIcon className="size-4" />
        </button>
        <DeskThumb layout={desk.pieces} className="h-9 w-14" />

        {confirming ? (
          <>
            <p role="alert" className="min-w-0 flex-1 text-sm">
              <span className="font-semibold">Delete {desk.name}?</span>{" "}
              <span className="text-text-2">Its layout is gone for good.</span>
            </p>
            <Button
              size="sm"
              variant="outline"
              autoFocus
              onClick={() => {
                onConfirm(false)
                focusMore(rowRef.current?.parentElement ?? null, desk.id)
              }}
            >
              Keep
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                desks.remove(desk.id)
                onConfirm(false)
                // The row is gone, so the grip now in its place (or the last one) takes focus.
                requestAnimationFrame(() => {
                  const grips = document.querySelectorAll<HTMLElement>(
                    "[data-desk-row] [data-grip]",
                  )
                  grips[Math.min(index, grips.length - 1)]?.focus()
                })
              }}
            >
              <Trash2Icon />
              Delete
            </Button>
          </>
        ) : (
          <>
            {renaming ? (
              <RenameField
                desk={desk}
                autoFocus={!fromMenu}
                onDone={(how) => {
                  onRename(false)
                  // Leaving the field by a click lets focus go where the click went.
                  if (how === "enter") focusMore(rowRef.current?.parentElement ?? null, desk.id)
                }}
              />
            ) : (
              <span
                className="min-w-0 flex-1 truncate text-sm font-semibold"
                onDoubleClick={() => onRename(true)}
              >
                {desk.name}
              </span>
            )}
            <DeskKey shortcut={shortcutFor(index)} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  data-more
                  variant="outline"
                  size="icon-sm"
                  aria-label={`More for ${desk.name}`}
                >
                  <EllipsisIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48 bg-popover"
                onCloseAutoFocus={(e) => {
                  const speak = moved.current
                  moved.current = null
                  if (speak) {
                    e.preventDefault()
                    speak()
                    requestAnimationFrame(() =>
                      rowRef.current?.querySelector<HTMLElement>("[data-more]")?.focus(),
                    )
                    return
                  }
                  if (!fromMenu) return
                  e.preventDefault()
                  setFromMenu(false)
                  rowRef.current?.querySelector("input")?.focus()
                }}
              >
                <DropdownMenuItem
                  onSelect={() => {
                    setFromMenu(true)
                    onRename(true)
                  }}
                >
                  <PencilIcon />
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => desks.duplicate(desk.id)}>
                  <CopyIcon />
                  Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={index === 0}
                  onSelect={() =>
                    (moved.current = holdSaid(() => desks.reorder(desk.id, index - 1)))
                  }
                >
                  <ArrowUpIcon />
                  Move up
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={index === count - 1}
                  onSelect={() =>
                    (moved.current = holdSaid(() => desks.reorder(desk.id, index + 1)))
                  }
                >
                  <ArrowDownIcon />
                  Move down
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={last} onSelect={() => onConfirm(true)}>
                  <Trash2Icon />
                  {last ? "Keep at least one desk" : "Delete…"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
    </li>
  )
}

/** Inline rename. Enter or leaving the field saves, Esc (handled by the dialog) backs out. */
function RenameField({
  desk,
  autoFocus,
  onDone,
}: {
  desk: Desk
  autoFocus: boolean
  onDone: (how: "enter" | "blur") => void
}) {
  const [name, setName] = useState(desk.name)
  const [problem, setProblem] = useState<string | null>(null)
  // Esc or Enter unmounts the field, which can fire a blur. That blur must not save again.
  const done = useRef(false)
  const save = (how: "enter" | "blur") => {
    if (done.current) return
    const result = desks.rename(desk.id, name)
    if (result !== "ok") {
      // The field stays open so the name is not lost without a word.
      setProblem(result === "blank" ? "Give the desk a name." : "Another desk has that name.")
      return
    }
    done.current = true
    onDone(how)
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        autoFocus={autoFocus}
        aria-label={`Name for ${desk.name}`}
        aria-invalid={problem !== null}
        maxLength={NAME_MAX}
        value={name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setName(e.target.value)
          setProblem(null)
        }}
        onBlur={() => save("blur")}
        onKeyDown={(e) => {
          if (e.key === "Escape") done.current = true
          if (e.key === "Enter") {
            e.preventDefault()
            save("enter")
          }
        }}
        className="h-9 flex-1"
      />
      {problem && (
        <p role="alert" className="text-xs text-warning">
          {problem}
        </p>
      )}
    </div>
  )
}
