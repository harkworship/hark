/** How the media library looks: its views, its sort order, and which were picked last. */
import { useState } from "react"
import {
  ImageIcon,
  Grid2x2Icon,
  LayoutGridIcon,
  Grid3x3Icon,
  LayoutListIcon,
  ListIcon,
} from "lucide-react"

export type MediaFilter = "all" | "image" | "video"
export type MediaView = "large" | "medium" | "small" | "tiles" | "list"
export type MediaSort = "name" | "newest" | "type"

const VIEW_STORAGE_KEY = "hark.mediaView"
const SORT_STORAGE_KEY = "hark.mediaSort"

export const VIEWS: { value: MediaView; label: string; Icon: typeof ImageIcon }[] = [
  { value: "large", label: "Large icons", Icon: Grid2x2Icon },
  { value: "medium", label: "Medium icons", Icon: LayoutGridIcon },
  { value: "small", label: "Small icons", Icon: Grid3x3Icon },
  { value: "tiles", label: "Tiles", Icon: LayoutListIcon },
  { value: "list", label: "List", Icon: ListIcon },
]

/** The view and sort order, remembered across sessions. */
export function useMediaLook() {
  const [view, setViewState] = useState<MediaView>(() => {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY) as MediaView | null
    return saved && VIEWS.some((v) => v.value === saved) ? saved : "medium"
  })
  const [sort, setSortState] = useState<MediaSort>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as MediaSort | null
    return saved && ["name", "newest", "type"].includes(saved) ? saved : "newest"
  })

  // The choice is saved where it is made, not in an effect.
  const setView = (v: MediaView) => {
    setViewState(v)
    localStorage.setItem(VIEW_STORAGE_KEY, v)
  }
  const setSort = (v: MediaSort) => {
    setSortState(v)
    localStorage.setItem(SORT_STORAGE_KEY, v)
  }
  return { view, sort, setView, setSort }
}
