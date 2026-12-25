/** The slide grid's picking, keys and dragging. */
import {
  useCallback,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react"
import { notify } from "@/engine/notify"
import { startMove } from "@/lib/dragged"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide } from "@/types/presentation"
import { gridCommand } from "../keys"
import { openSlide } from "./actions"
import { dropIndex, gapAt, rangeIds, shiftIndex } from "./slide-order"
import { studioUi, useStudioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

const setSel = (ids: string[]) => studioUi.set({ slideSel: ids })

/** The picked slides that are still in the deck. */
const stillIn = (slides: Slide[], sel: string[]) =>
  sel.filter((id) => slides.some((s) => s.id === id))

/** The slides from where the last pick started to `id`. It starts at `from` when that slide is gone. */
function rangeTo(anchor: { current: string | null }, slides: Slide[], from: string, id: string) {
  if (!slides.some((s) => s.id === anchor.current)) anchor.current = from
  return rangeIds(slides, anchor.current, id)
}

/** The picked slides, the focused one, and the clicks and keys that act on them. */
export function useGridPicks(slides: Slide[], cols: number) {
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const sel = useStudioUi((s) => s.slideSel)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [said, say] = useState("")
  const anchor = useRef<string | null>(null)

  const current =
    focusId && slides.some((s) => s.id === focusId)
      ? focusId
      : (sel[0] ?? activeSlideId ?? slides[0]?.id)
  const picked = stillIn(slides, sel)

  const focus = (id: string) => {
    setFocusId(id)
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-grid-button="${id}"]`)?.focus(),
    )
  }

  const pickOne = useCallback((id: string) => {
    setFocusId(id)
    setSel([id])
    anchor.current = id
  }, [])

  // Reads the stores when clicked, so it stays the same and no tile redraws for it.
  const onPick = useCallback(
    (e: MouseEvent, id: string) => {
      const slides = ps().draft?.slides ?? []
      const picked = stillIn(slides, studioUi.get().slideSel)
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) return pickOne(id)
      setFocusId(id)
      if (e.shiftKey) {
        setSel(rangeTo(anchor, slides, picked[0] ?? ps().activeSlideId ?? id, id))
      } else {
        setSel(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
        anchor.current = id
      }
    },
    [pickOne],
  )

  /** Tells a screen reader where the slides went. */
  const sayMoved = (ids: string[]) => {
    const after = usePresentationStore.getState().draft?.slides ?? []
    const at = after.findIndex((s) => s.id === ids[0])
    say(
      ids.length > 1
        ? `Moved ${ids.length} slides to position ${at + 1}`
        : `Moved to position ${at + 1}`,
    )
  }

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const id = (e.target as HTMLElement).dataset.gridButton
    if (!id) return
    const cmd = gridCommand(e, cols)
    if (!cmd) return
    // Esc narrows a selection of several to this slide. Otherwise it goes on
    // to the studio, which backs out of the grid to the slide being edited.
    if (cmd.kind === "escape" && picked.length <= 1) return
    e.preventDefault()
    e.stopPropagation()
    const i = slides.findIndex((s) => s.id === id)
    switch (cmd.kind) {
      case "focus": {
        const next = slides[Math.max(0, Math.min(slides.length - 1, i + cmd.delta))]
        if (!next) return
        if (cmd.extend) setSel(rangeTo(anchor, slides, id, next.id))
        else {
          setSel([next.id])
          anchor.current = next.id
        }
        focus(next.id)
        return
      }
      case "move": {
        const ids = picked.includes(id) ? picked : [id]
        ps().moveSlides(ids, shiftIndex(slides, ids, cmd.delta))
        sayMoved(ids)
        focus(id)
        return
      }
      case "open":
        openSlide(id)
        return
      case "toggle":
        setSel(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
        anchor.current = id
        return
      case "delete": {
        const ids = picked.includes(id) ? picked : [id]
        if (ids.length >= slides.length) {
          notify.info("A deck keeps at least one slide", { id: "keep-a-slide" })
          return
        }
        ps().deleteSlides(ids)
        setSel([])
        const left = usePresentationStore.getState().draft?.slides ?? []
        // The slide that moved up into the place of this one.
        const at = slides.slice(0, i).filter((s) => !ids.includes(s.id)).length
        const next = left[Math.min(at, left.length - 1)]
        if (next) {
          focus(next.id)
          anchor.current = next.id
        }
        say(ids.length > 1 ? `Deleted ${ids.length} slides` : "Slide deleted")
        return
      }
      case "duplicate":
        ps().duplicateSlides(picked.includes(id) ? picked : [id])
        return
      case "selectAll":
        setSel(slides.map((s) => s.id))
        return
      case "escape":
        setSel([id])
        anchor.current = id
        return
    }
  }

  return { current, picked, said, setSel, sayMoved, focus, pickOne, onPick, onKeyDown }
}

/** Dragging slides to a new place. `gap` is where they would land. */
export function useGridDrag(slides: Slide[], picks: ReturnType<typeof useGridPicks>) {
  const { picked, setSel, sayMoved } = picks
  const [drag, setDrag] = useState<string[] | null>(null)
  const [gap, setGap] = useState<number | null>(null)
  const end = () => {
    setDrag(null)
    setGap(null)
  }

  const handlers = {
    onDragStart: (e: DragEvent<HTMLElement>) => {
      const id = (e.target as HTMLElement).dataset.gridButton
      if (!id) return
      if (!picked.includes(id)) setSel([id])
      setDrag(picked.includes(id) ? picked : [id])
      startMove(e)
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!drag) return
      const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-grid-slide]")
      // The landing line sits between tiles, so letting go on it counts too.
      if (tile || gap !== null) e.preventDefault()
      if (!tile) return
      const i = slides.findIndex((s) => s.id === tile.dataset.gridSlide)
      const r = tile.getBoundingClientRect()
      setGap(gapAt(i, e.clientX, r.left, r.right))
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      if (drag && gap !== null) {
        ps().moveSlides(drag, dropIndex(slides, drag, gap))
        sayMoved(drag)
      }
      end()
    },
    onDragEnd: end,
  }
  return { drag, gap, handlers }
}
