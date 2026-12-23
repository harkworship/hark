/** How the deck library looks: its views, its sort order, and which were picked last. */
import { useState } from "react"

export type PresView = "large" | "medium" | "small" | "tiles" | "list"
export type PresSort = "newest" | "name"

const VIEW_STORAGE_KEY = "hark.presView"
const SORT_STORAGE_KEY = "hark.presSort"

export const VIEWS: { value: PresView; label: string }[] = [
  { value: "large", label: "Large" },
  { value: "medium", label: "Medium" },
  { value: "small", label: "Small" },
  { value: "tiles", label: "Tiles" },
  { value: "list", label: "List" },
]

export const SORTS: { value: PresSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name" },
]

/** The view and sort order, remembered across sessions. */
export function useDeckLook() {
  const [view, setViewState] = useState<PresView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as PresView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSortState] = useState<PresSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as PresSort | null
    return saved === "name" || saved === "newest" ? saved : "newest"
  })

  // The choice is saved where it is made, not in an effect.
  const setView = (v: PresView) => {
    setViewState(v)
    localStorage.setItem(VIEW_STORAGE_KEY, v)
  }
  const setSort = (v: PresSort) => {
    setSortState(v)
    localStorage.setItem(SORT_STORAGE_KEY, v)
  }
  return { view, sort, setView, setSort }
}
