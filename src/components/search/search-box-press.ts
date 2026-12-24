import type { DialogContent } from "@/components/ui/dialog"
import { library } from "@/search/library"
import { search } from "@/search/store"

type OutsidePress = Parameters<
  NonNullable<React.ComponentProps<typeof DialogContent>["onPointerDownOutside"]>
>[0]

/** For a button on the desk that opens the finder. */
export const OPENS_FINDER = { "data-opens-finder": "" }

/**
 * For a search window's `onPointerDownOutside`. The Search box stays in sight
 * behind the window, but the dimmed layer takes a press on it, which would only
 * close the window. The operator would then type into the page, where Space is
 * Show and B is Blank. So a press there opens the finder, as the box does.
 * Returns whether it did.
 */
export function pressSearchBox(e: OutsidePress): boolean {
  const { button, clientX: x, clientY: y } = e.detail.originalEvent
  const onBox = [...document.querySelectorAll("[data-opens-finder]")].some((el) => {
    const r = el.getBoundingClientRect()
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom
  })
  if (button !== 0 || !onBox) return false
  e.preventDefault()
  library.close()
  search.openFinder()
  // The webview takes focus off the field once this press is handled, so put it back after.
  setTimeout(() => {
    const field = document.querySelector<HTMLInputElement>('[aria-controls="finder-list"]')
    field?.focus()
    field?.select()
  })
  return true
}
