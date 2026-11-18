import type { Layout, PieceId } from "./model"

/**
 * Run `change`, which starts or leaves edit layout and so unmounts the
 * buttons of one mode. When focus was on one of those it would drop to the
 * page, so it goes to `target`, or the desk button when that is not there.
 * Focus that was on the page stays there, so Space and Enter still Take.
 */
export function changeEdit(change: () => void, target = "[data-desk-button]"): void {
  const before = document.activeElement
  change()
  requestAnimationFrame(() => {
    if (!before || before === document.body || before.isConnected) return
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
