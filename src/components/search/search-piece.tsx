import { useState } from "react"
import { BookOpenIcon, SearchIcon } from "lucide-react"
import { MediaTab } from "@/components/panels/media-tab"
import { PresentationsTab } from "@/components/panels/presentations-tab"
import { SongsTab } from "@/components/panels/songs-tab"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PanelHeader, PieceMenu, PIECE_TILE } from "@/components/ui/panel-header"
import { cn } from "@/lib/utils"
import { songActions } from "@/hooks/use-songs"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { search } from "@/search/store"
import { Choice } from "./parts"

type Library = "songs" | "media" | "slides"

const LIBRARIES: { value: Library; label: string }[] = [
  { value: "songs", label: "Songs" },
  { value: "media", label: "Media" },
  { value: "slides", label: "Slides" },
]

/**
 * The Search piece on a desk. Its field opens the finder on every library
 * (the finder key opens it on songs), and the Bible button opens the picker. Below sit the song, media and slide
 * libraries for browsing.
 */
export function SearchPiece() {
  const [library, setLibrary] = useState<Library>("songs")
  return (
    <div data-slot="search-piece" className={cn(PIECE_TILE, "flex-1")}>
      <PanelHeader title="Search">
        <PieceMenu label="Search options">
          <DropdownMenuItem onSelect={() => search.openPicker()}>
            <BookOpenIcon />
            Pick a verse
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => search.openFinder()}>
            <SearchIcon />
            Open the finder
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>
      <div className="flex shrink-0 items-center gap-2 px-4 pb-4">
        <button
          type="button"
          onClick={() => search.openFinder()}
          className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-field-edge bg-control py-0 pr-1.5 pl-4 text-left text-sm text-text-2 outline-none hover:text-text focus-visible:shadow-focus"
        >
          <SearchIcon aria-hidden className="size-[18px] shrink-0" />
          <span className="truncate">Search verses, hymns, media</span>
          <span className="flex-1" />
          <span className="flex h-8 shrink-0 items-center rounded-full bg-inset px-2.5">
            <kbd className="font-sans text-compact font-semibold text-text-2">
              {useKeyLabel("findSong")}
            </kbd>
          </span>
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
        className="shrink-0 px-4 pb-2"
      />
      {library === "songs" && <SongsTab />}
      {library === "media" && <MediaTab />}
      {library === "slides" && <PresentationsTab />}
    </div>
  )
}
