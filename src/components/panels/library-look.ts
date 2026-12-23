/** What the deck and media libraries share about how they look: the views, the order, and remembering both. */
import { useState } from "react"

export type LibraryView = "large" | "medium" | "small" | "tiles" | "list"
export type LibrarySort = "newest" | "name"

/** A choice remembered across sessions. A saved value that is no longer an option is ignored. */
export function useRemembered<T extends string>(key: string, options: { value: T }[], first: T) {
  const [value, setValue] = useState<T>(() => {
    const saved = localStorage.getItem(key)
    return options.find((o) => o.value === saved)?.value ?? first
  })
  // The choice is saved where it is made, not in an effect.
  const pick = (v: T) => {
    setValue(v)
    localStorage.setItem(key, v)
  }
  return [value, pick] as const
}

/** The items by name, or with the newest first. */
export function inOrder<T>(
  items: T[],
  sort: LibrarySort,
  name: (item: T) => string,
  added: (item: T) => number,
): T[] {
  return [...items].sort(
    sort === "name" ? (a, b) => name(a).localeCompare(name(b)) : (a, b) => added(b) - added(a),
  )
}
