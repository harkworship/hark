import { useState } from "react"
import { BookOpenIcon, SearchIcon } from "lucide-react"
import { MediaTab } from "@/components/panels/media-tab"
import { PresentationsTab } from "@/components/panels/presentations-tab"
import { SongsTab } from "@/components/panels/songs-tab"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { songActions } from "@/hooks/use-songs"
import { MOD } from "@/lib/keys"
import { search } from "@/search/store"
import { Choice } from "./parts"

type Library = "songs" | "media" | "slides"

const LIBRARIES: { value: Library; label: string }[] = [
  { value: "songs", label: "Songs" },
  { value: "media", label: "Media" },
  { value: "slides", label: "Slides" },
]

/**
 * The Search piece on a desk. Its field opens the finder, the same as ⌘K, and
 * the Bible button opens the picker. Below sit the song, media and slide
 * libraries for browsing.
 */
export function SearchPiece() {
  const [library, setLibrary] = useState<Library>("songs")
  return (
    <div data-slot="search-piece" className={PIECE_SHELL}>
      <PanelHeader
        title="Search"
        menu={
          <>
            <DropdownMenuItem onSelect={() => search.openFinder()}>
              <SearchIcon />
              Find
              <kbd className="ml-auto font-sans text-xs text-text-3">{MOD}K</kbd>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => search.openPicker()}>
              <BookOpenIcon />
              Choose a Bible verse
            </DropdownMenuItem>
          </>
        }
      />
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => search.openFinder()}
          className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-full bg-inset px-4 text-left text-sm text-text-2 outline-none hover:text-text focus-visible:shadow-focus"
        >
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          <span className="truncate">Search verses, hymns, media</span>
          <span className="flex-1" />
          <kbd className="shrink-0 font-sans text-xs font-semibold text-text-3">{MOD}K</kbd>
        </button>
        <Button variant="secondary" onClick={() => search.openPicker()}>
          <BookOpenIcon />
          Bible
        </Button>
      </div>
      <Choice
        label="Library"
        value={library}
        options={LIBRARIES}
        onChange={(next) => {
          // Songs opens with an empty field, so show the browse list, not
          // what an earlier search left in the store.
          if (next === "songs" && library !== "songs") void songActions.search("")
          setLibrary(next)
        }}
        className="shrink-0 border-b border-hairline px-2 py-2"
      />
      {library === "songs" && <SongsTab />}
      {library === "media" && <MediaTab />}
      {library === "slides" && <PresentationsTab />}
    </div>
  )
}
