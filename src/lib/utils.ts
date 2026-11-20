import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Hides a row's actions until the pointer is over the row or focus is inside
 * it, so a keyboard user sees the button they tab to. The row needs `group`.
 */
export const REVEAL_IN_ROW =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
