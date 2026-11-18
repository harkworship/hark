import type { Layout, PieceId } from "./model"

/**
 * Starting or leaving edit layout unmounts the button that did it. When focus
 * was on that button it would drop to the page, so it goes to `target`, or
 * the desk button when that is not there.
 */
export function refocusAfterEdit(target = "[data-desk-button]"): void {
  requestAnimationFrame(() => {
    const now = document.activeElement
    if (now && now !== document.body && now.isConnected) return
    const el =
      document.querySelector<HTMLElement>(target) ??
      document.querySelector<HTMLElement>("[data-desk-button]")
    el?.focus()
  })
}

/**
 * A piece that leaves the desk stays mounted but hidden, and a field in it can
 * keep focus. Space and B would then go to the field instead of Take and
 * Black, so focus leaves it.
 */
export function dropFocusOffDesk(layout: Layout): void {
  const now = document.activeElement
  const id = now?.closest<HTMLElement>("[data-piece]")?.dataset.piece as PieceId | undefined
  if (id && !layout[id] && now instanceof HTMLElement) now.blur()
}
