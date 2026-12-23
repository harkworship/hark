import {
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react"
import { StudioContextMenu, type MenuSpec } from "@/components/ui/menu"
import { focusHoldsKeys, isField, keepFocus } from "@/engine/key-focus"

/** What a screen reader says after a row's name. */
export const ROW_HELP = "Enter puts it in Preview. Shift F10 opens its menu."

const rowOf = (el: EventTarget) =>
  el instanceof Element ? el.closest<HTMLElement>("[data-row]") : null

/**
 * The tile over or under `row`: the last one on that line that starts no
 * further right, or the first one there. Read from where the tiles are, since
 * a grid can hold cells that aren't rows, such as the card of a deck being built.
 */
function overOrUnder(rows: HTMLElement[], row: HTMLElement, by: 1 | -1): HTMLElement {
  const past = rows.filter((r) => (r.offsetTop - row.offsetTop) * by > 0)
  const top = past.at(by === 1 ? 0 : -1)?.offsetTop
  const line = past.filter((r) => r.offsetTop === top)
  return line.filter((r) => r.offsetLeft <= row.offsetLeft).at(-1) ?? line[0] ?? row
}

/** The row a key moves to from `row`, or null for a key that isn't the list's. */
function step(key: string, rows: HTMLElement[], row: HTMLElement, grid: boolean) {
  const beside = (by: 1 | -1) => rows[rows.indexOf(row) + by] ?? row
  // Tiles in one column are a list.
  const tiles = grid && rows.some((r, i) => r.offsetTop === rows[i + 1]?.offsetTop)
  if (key === "Home") return rows[0]!
  if (key === "End") return rows.at(-1)!
  if (key === "ArrowUp") return tiles ? overOrUnder(rows, row, -1) : beside(-1)
  if (key === "ArrowDown") return tiles ? overOrUnder(rows, row, 1) : beside(1)
  if (key === "ArrowLeft" && tiles) return beside(-1)
  if (key === "ArrowRight" && tiles) return beside(1)
  return null
}

/**
 * A list whose rows aren't buttons, such as the schedule and the Library's
 * decks and media, for the keyboard. It is one Tab stop. From a row reached with Tab
 * the arrows, Home and End move to another, and none of them reach the page,
 * where they would step the screen. After a click the page keeps its keys.
 * The menu key, Shift F10 and a right click open a row's menu, one for the
 * whole list. A row is a direct child with its id in `data-row`, and has
 * `tabIndex` 0 when it is the `stop`. Other children are not the list's.
 */
export function RowList({
  ids,
  picked = null,
  grid = false,
  menu,
  className,
  children,
}: {
  ids: string[]
  /** The selected row. Tab goes to it, until the arrows have moved on from it. */
  picked?: string | null
  /** Tiles side by side, so left and right move as well. */
  grid?: boolean
  menu: (id: string, row: HTMLElement) => { title: string; spec: MenuSpec } | null
  className?: string
  children: (stop: string | undefined) => ReactNode
}) {
  const [at, setAt] = useState<{ id: string; picked: string | null } | null>(null)
  const [menuRow, setMenuRow] = useState<HTMLElement | null>(null)
  const stop = [at?.picked === picked ? at.id : null, picked].find((id) => id && ids.includes(id))
  const open = menuRow && menu(menuRow.dataset.row!, menuRow)

  const onFocus = (e: FocusEvent) => {
    const id = rowOf(e.target)?.dataset.row
    if (id && (id !== at?.id || picked !== at.picked)) setAt({ id, picked })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const row = rowOf(e.target)
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return
    if (isField(document.activeElement) || !focusHoldsKeys()) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]")]
    const to = step(e.key, rows, row, grid)
    if (!to) return
    e.preventDefault()
    keepFocus(to, true)
  }

  /** Aim the menu at the row under the press. Between rows there is no menu. */
  const aim = (e: MouseEvent | PointerEvent) => {
    const row = rowOf(e.target)
    if (row) setMenuRow(row)
    else e.preventDefault()
  }

  return (
    <StudioContextMenu title={open?.title} spec={open?.spec ?? []}>
      <div
        className={className}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onContextMenu={aim}
        // A long press opens it on a touch screen.
        onPointerDown={(e) => e.pointerType === "touch" && aim(e)}
        // A name being changed keeps the field's own menu, with Paste.
        onContextMenuCapture={(e) => isField(e.target as Element) && e.stopPropagation()}
      >
        {children(stop ?? ids[0])}
      </div>
    </StudioContextMenu>
  )
}
