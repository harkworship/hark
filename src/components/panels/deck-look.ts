/** How the deck library looks: its views, its sort order, and which were picked last. */
import { useRemembered, type LibrarySort, type LibraryView } from "./library-look"

export const VIEWS: { value: LibraryView; label: string }[] = [
  { value: "large", label: "Large" },
  { value: "medium", label: "Medium" },
  { value: "small", label: "Small" },
  { value: "tiles", label: "Tiles" },
  { value: "list", label: "List" },
]

export const SORTS: { value: LibrarySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name" },
]

/** The view and sort order, remembered across sessions. */
export function useDeckLook() {
  const [view, setView] = useRemembered("hark.presView", VIEWS, "medium")
  const [sort, setSort] = useRemembered("hark.presSort", SORTS, "newest")
  return { view, sort, setView, setSort }
}
