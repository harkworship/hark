import { useState, type DragEvent, type KeyboardEvent } from "react"
import {
  EyeIcon,
  EyeOffIcon,
  FilmIcon,
  GripVerticalIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  ShapesIcon,
  TypeIcon,
  Volume2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { startMove } from "@/lib/dragged"
import { ALT } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideElement } from "@/types/presentation"
import { Helper, Tip } from "../../shell"
import { act, select } from "../actions"
import { elementLabel, moveLayer, toggleLockEls } from "../ops"
import { useCurrentElements } from "../hooks"
import { ps } from "../toolbars/panels-behind"

function layerIcon(el: SlideElement) {
  if (el.type === "text") return TypeIcon
  if (el.type === "image") return ImageIcon
  if (el.type === "video") return FilmIcon
  if (el.type === "audio") return Volume2Icon
  return ShapesIcon
}

/** WebKit draws no ring for a move from code after a click, unless it is asked to. */
const focusRow = (id: string) =>
  document.querySelector<HTMLElement>(`[data-layer="${id}"]`)?.focus({ focusVisible: true })

export function LayersTab() {
  const elements = useCurrentElements()
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const rows = [...elements].sort((a, b) => b.zIndex - a.zIndex)

  if (rows.length === 0)
    return <Helper>Nothing on this slide yet. Add text, a shape or a photo.</Helper>

  const onDragOver = (e: DragEvent, i: number) => {
    if (!dragId) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect()
    setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    if (dragId && dropAt !== null) {
      const from = rows.findIndex((x) => x.id === dragId)
      const to = dropAt > from ? dropAt - 1 : dropAt
      if (to !== from) ps().commitElements((els) => moveLayer(els, dragId, to))
    }
    setDragId(null)
    setDropAt(null)
  }
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, el: SlideElement, i: number) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      // The same as Delete on the canvas, for the row that has focus.
      e.preventDefault()
      e.stopPropagation()
      if (el.locked) return
      // Focus moves to a neighbour first, so it stays in the list.
      const near = rows[i + 1] ?? rows[i - 1]
      if (near) focusRow(near.id)
      select([el.id])
      act.remove()
      return
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
    e.preventDefault()
    e.stopPropagation()
    if (e.altKey) {
      // Alt with an arrow moves the layer itself, and focus follows it.
      select([el.id])
      act.stack(e.key === "ArrowUp" ? "forward" : "backward")
      requestAnimationFrame(() => focusRow(el.id))
      return
    }
    const next = rows[i + (e.key === "ArrowUp" ? -1 : 1)]
    if (next) focusRow(next.id)
  }

  return (
    <>
      <ul
        aria-label="Layers, top first"
        className="flex flex-col gap-1"
        // The landing line sits between rows, so letting go on it counts too.
        onDragOver={(e) => dropAt !== null && e.preventDefault()}
        onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}
        onDrop={onDrop}
      >
        {rows.map((el, i) => {
          const Icon = layerIcon(el)
          const on = selectedIds.includes(el.id)
          return (
            <li
              key={el.id}
              draggable
              onDragStart={(e) => {
                setDragId(el.id)
                startMove(e)
              }}
              onDragEnd={() => {
                setDragId(null)
                setDropAt(null)
              }}
              onDragOver={(e) => onDragOver(e, i)}
              className={cn(
                "relative flex h-12 items-center gap-1 rounded-md pr-1 pl-1.5",
                on ? "bg-control-hover" : "hover:bg-control",
                dragId === el.id && "opacity-50",
              )}
            >
              {dropAt === i && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 right-2 left-2 h-0.5 rounded bg-action"
                />
              )}
              {dropAt === i + 1 && i === rows.length - 1 && (
                <span
                  aria-hidden
                  className="absolute right-2 -bottom-0.5 left-2 h-0.5 rounded bg-action"
                />
              )}
              <GripVerticalIcon className="size-4 shrink-0 cursor-grab text-text-3" aria-hidden />
              <button
                type="button"
                data-layer={el.id}
                aria-pressed={on}
                aria-label={`${elementLabel(el)}${el.hidden ? ", hidden" : ""}${el.locked ? ", locked" : ""}. ${ALT.trim()} and arrows move it up or down.`}
                onClick={(e) => {
                  const cur = ps().selectedIds
                  if (e.shiftKey) select(on ? cur.filter((x) => x !== el.id) : [...cur, el.id])
                  else select([el.id])
                }}
                onKeyDown={(e) => onKey(e, el, i)}
                className={cn(
                  "flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 text-left text-[14px] text-text outline-none focus-visible:shadow-focus",
                  el.hidden && "text-text-3",
                )}
              >
                <Icon className="size-4 shrink-0 text-text-2" aria-hidden />
                <span className="truncate">{elementLabel(el)}</span>
              </button>
              <Tip label={el.hidden ? "Show" : "Hide"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={el.hidden ? `Show ${elementLabel(el)}` : `Hide ${elementLabel(el)}`}
                  onClick={() => act.hide([el.id])}
                >
                  {el.hidden ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </Tip>
              <Tip label={el.locked ? "Unlock" : "Lock"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={el.locked ? `Unlock ${elementLabel(el)}` : `Lock ${elementLabel(el)}`}
                  onClick={() => ps().commitElements((els) => toggleLockEls(els, [el.id]))}
                >
                  {el.locked ? <LockIcon /> : <LockOpenIcon />}
                </Button>
              </Tip>
            </li>
          )
        })}
      </ul>
      <Helper>Drag to restack. Top of the list is in front.</Helper>
    </>
  )
}
