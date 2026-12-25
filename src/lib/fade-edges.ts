/**
 * Mark which ends of a scrolling box hide more, for the `fade-edges` class to
 * fade them, so the last row in view is never sliced off flat. Used as the
 * box's ref. It writes the attributes itself, so scrolling draws nothing again.
 */
export function fadeEdges(box: HTMLElement | null) {
  if (!box || typeof ResizeObserver === "undefined") return
  const mark = () => {
    const past = box.scrollHeight - box.clientHeight - box.scrollTop
    // A box at its end can stop part of a pixel short of it.
    box.toggleAttribute("data-more-above", box.scrollTop > 1)
    box.toggleAttribute("data-more-below", past > 1)
  }
  mark()
  box.addEventListener("scroll", mark, { passive: true })
  const size = new ResizeObserver(mark)
  const watch = () => {
    size.disconnect()
    for (const el of [box, ...box.children]) size.observe(el)
  }
  watch()
  // The words in it come and go, such as an empty list getting its first row.
  const rows = new MutationObserver(watch)
  rows.observe(box, { childList: true })
  return () => {
    box.removeEventListener("scroll", mark)
    size.disconnect()
    rows.disconnect()
  }
}

/** How much of the bottom of a `fade-edges` box is faded, to keep a row clear of it. */
export const fadedBelow = (box: HTMLElement) =>
  box.hasAttribute("data-more-below") ? Math.min(24, box.clientHeight * 0.12) : 0
