/** How the media library looks: its views, its sort order, and which were picked last. */
import {
  ImageIcon,
  Grid2x2Icon,
  LayoutGridIcon,
  Grid3x3Icon,
  LayoutListIcon,
  ListIcon,
} from "lucide-react"
import { useRemembered, type LibrarySort, type LibraryView } from "./library-look"

export type MediaFilter = "all" | "image" | "video"
export type MediaSort = LibrarySort | "type"

export const VIEWS: { value: LibraryView; label: string; Icon: typeof ImageIcon }[] = [
  { value: "large", label: "Large icons", Icon: Grid2x2Icon },
  { value: "medium", label: "Medium icons", Icon: LayoutGridIcon },
  { value: "small", label: "Small icons", Icon: Grid3x3Icon },
  { value: "tiles", label: "Tiles", Icon: LayoutListIcon },
  { value: "list", label: "List", Icon: ListIcon },
]

export const SORTS: { value: MediaSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name" },
  { value: "type", label: "Type" },
]

/** The view and sort order, remembered across sessions. */
export function useMediaLook() {
  const [view, setView] = useRemembered("hark.mediaView", VIEWS, "medium")
  const [sort, setSort] = useRemembered("hark.mediaSort", SORTS, "newest")
  return { view, sort, setView, setSort }
}
