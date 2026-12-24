/** What the decks and the media in the Library have in common, as rows of a `RowList`. */
import { useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react"
import { pressesRow, wayBack } from "@/engine/key-focus"
import { doublePress, isRepeat } from "@/lib/double-click"
import { startDrag, type Dragged } from "@/lib/dragged"
import { ROW_HELP } from "./row-list"

/** How an item is named, dragged, clicked and reached with the keyboard. */
export const rowProps = ({
  id,
  name,
  tabStop,
  drag,
  cue,
  show,
}: {
  id: string
  name: string
  /** The one item Tab goes to. */
  tabStop: boolean
  /** What a drag of it carries. */
  drag: Dragged
  /** Put it in Preview. */
  cue: () => void
  /** Put it on screen. */
  show: () => void
}) => ({
  "data-row": id,
  role: "group",
  "aria-label": name,
  "aria-description": ROW_HELP,
  tabIndex: tabStop ? 0 : -1,
  draggable: true,
  onDragStart: (e: DragEvent) => startDrag(e, drag),
  onClick: cue,
  onDoubleClick: doublePress(show),
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
    if (pressesRow(e)) cue()
  },
})

/** A button on an item. Tab reaches the ones on the item it goes to, and a press isn't the item's. */
export const rowButtonProps = (tabStop: boolean, act: (row: HTMLElement) => void) => ({
  tabIndex: tabStop ? undefined : -1,
  onClick: (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation()
    if (!isRepeat(e)) act(e.currentTarget.closest<HTMLElement>("[data-row]")!)
  },
})

/** Which item's name is a field. `startRename` and `endRename` stay the same functions. */
export function useRowRename() {
  const [renaming, setRenaming] = useState<string | null>(null)
  const back = useRef<ReturnType<typeof wayBack>>(undefined)
  const [acts] = useState(() => ({
    startRename: (id: string, row: HTMLElement) => {
      back.current = wayBack(row)
      setRenaming(id)
    },
    /** `byKey` when Enter or Esc ended it, so focus goes back to the item. */
    endRename: (byKey: boolean) => {
      if (byKey) back.current?.(false)
      setRenaming(null)
    },
  }))
  return { renaming, ...acts }
}
