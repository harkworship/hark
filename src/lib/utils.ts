import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// Without these, tailwind-merge reads `text-compact` as a colour and keeps
// `rounded-card` next to other radii. `text-2xs` already matches its size pattern.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["compact"], radius: ["card", "tile", "chip"] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Hides a row's actions until the pointer is over the row or focus is inside
 * it, so a keyboard user sees the button they tab to. The row needs `group`.
 */
export const REVEAL_IN_ROW =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"

/**
 * For the box around buttons that wait like that: they take no room until they
 * show, so a long name beside them can be read. A click on the row leaves it as
 * it is, the keyboard on the row or on a button opens it.
 */
export const ROOM_IN_ROW =
  "flex w-0 shrink-0 items-center gap-0.5 overflow-hidden group-hover:w-auto group-hover:overflow-visible group-focus-visible:w-auto group-focus-visible:overflow-visible focus-within:w-auto focus-within:overflow-visible"

/**
 * Lets a 24 px button be pressed over 36 px of height without looking any
 * bigger, or over 34 px when it has a border. The extra is empty space around
 * it, so use it where the nearest other control is at least 6 px above and
 * below and 2 px to each side. The small sizes of Button have such an area of
 * their own. On `icon-xs` this keeps it off the buttons on either side.
 */
export const TALL_HIT = "relative after:absolute after:-inset-x-0.5 after:-inset-y-1.5"

/**
 * Leaves what is inside a box undrawn until the box scrolls near the view, for
 * long lists. The box needs a size of its own, and it clips anything inside
 * that sticks out, so keep rings and markers on the box or outside it.
 */
export const SKIP_OUT_OF_VIEW = "[content-visibility:auto]"
