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
 * Leaves what is inside a box undrawn until the box scrolls near the view, for
 * long lists. The box needs a size of its own, and it clips anything inside
 * that sticks out, so keep rings and markers on the box or outside it.
 */
export const SKIP_OUT_OF_VIEW = "[content-visibility:auto]"
