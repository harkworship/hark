import { search } from "@/search/store"

/** For a button on the desk that opens the finder. */
export const OPENS_FINDER = { "data-opens-finder": "" }

const OPENERS = "[data-opens-finder]"

/** Windows, questions and menus that are open, and not on their way out. */
const IN_FRONT = ["dialog", "alertdialog", "menu", "listbox"]
  .map((role) => `[role="${role}"][data-state="open"]`)
  .concat('[aria-modal="true"]')
  .join()

/** Whether a press lands where the Search box is, whatever is in front of it. */
export function onSearchBox({ button, clientX: x, clientY: y }: MouseEvent): boolean {
  if (button !== 0) return false
  return [...document.querySelectorAll(OPENERS)].some((el) => {
    const r = el.getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  })
}

/**
 * The webview takes focus off the field once a press is handled, so put it back
 * after. The field marks its words as it gets focus. One that kept it may hold
 * a letter typed since, which must not be marked for the next one to replace.
 */
export function typeInFinder(): void {
  setTimeout(() => document.querySelector<HTMLElement>('[aria-controls="finder-list"]')?.focus())
}

/**
 * The Search box stays in sight behind an open window or menu, but a press on
 * it only closes what is in front. The operator would then type into the page,
 * where Space is Show and B is Blank. So once that has closed, the finder
 * opens, as the box does. It stays shut while something is still open: a
 * window that didn't close, or the one a smaller window was opened from.
 */
export function watchSearchBox(): () => void {
  const onPress = (e: PointerEvent) => {
    const at = e.target as Element
    if (!document.querySelector(IN_FRONT) || at.closest(`${OPENERS},${IN_FRONT}`)) return
    if (!onSearchBox(e)) return
    setTimeout(() => {
      if (document.querySelector(IN_FRONT)) return
      search.openFinder()
      typeInFinder()
    })
  }
  document.addEventListener("pointerdown", onPress, true)
  return () => document.removeEventListener("pointerdown", onPress, true)
}
