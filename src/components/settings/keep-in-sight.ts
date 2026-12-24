import { SECTION_TITLE } from "./parts"

/**
 * The ref of something a button low in the section opens under itself. It
 * would open below the fold, so the section scrolls to it, and again as it
 * grows. If the operator has scrolled back up, it leaves them there.
 */
export function keepInSight(opened: HTMLElement | null) {
  const section = opened?.closest(`[aria-labelledby="${SECTION_TITLE}"]`)
  if (!opened || !section) return
  let at = 0
  const grown = new ResizeObserver(() => {
    if (section.scrollTop < at) return
    opened.scrollIntoView({ block: "nearest" })
    at = section.scrollTop
  })
  grown.observe(opened)
  return () => grown.disconnect()
}
