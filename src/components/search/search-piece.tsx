import { useState } from "react"
import { BookOpenIcon, ImageIcon, MusicIcon, PresentationIcon, SearchIcon } from "lucide-react"
import { MediaTab } from "@/components/panels/media-tab"
import { PresentationsTab } from "@/components/panels/presentations-tab"
import { SongsTab } from "@/components/panels/songs-tab"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { songActions } from "@/hooks/use-songs"
import { MOD } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { search } from "@/search/store"
import { Choice } from "./parts"

type Library = "songs" | "media" | "slides"

const LIBRARIES: { value: Library; label: string }[] = [
  { value: "songs", label: "Songs" },
  { value: "media", label: "Media" },
  { value: "slides", label: "Slides" },
]

/**
 * The Search piece on a desk (Figma "Search"): the title and More, then the
 * field. The field opens the finder, the same as ⌘K. More also opens the
 * Bible picker and the song, media and slide libraries. A piece made taller
 * on a desk shows the libraries under the field as well.
 */
export function SearchPiece() {
  const [library, setLibrary] = useState<Library>("songs")
  const [browsing, setBrowsing] = useState(false)

  const choose = (next: Library) => {
    // Songs opens with an empty field, so show the browse list, not what an
    // earlier search left in the store.
    if (next === "songs" && library !== "songs") void songActions.search("")
    setLibrary(next)
  }
  const browse = (next: Library) => {
    choose(next)
    setBrowsing(true)
  }

  return (
    <div
      data-slot="search-piece"
      className={cn(PIECE_SHELL, "[container-type:size] [container-name:search-piece]")}
    >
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
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => browse("songs")}>
              <MusicIcon />
              Browse songs
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => browse("media")}>
              <ImageIcon />
              Browse media
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => browse("slides")}>
              <PresentationIcon />
              Browse slides
            </DropdownMenuItem>
          </>
        }
      />
      <button
        type="button"
        data-slot="search-field"
        onClick={() => search.openFinder()}
        className="flex h-11 w-full shrink-0 items-center gap-2.5 rounded-full bg-control pr-1.5 pl-4 text-left text-sm tracking-[-0.005em] text-text-2 inset-ring-1 inset-ring-hairline outline-none hover:bg-control-hover focus-visible:shadow-focus"
      >
        <SearchIcon aria-hidden className="size-5 shrink-0 text-text" />
        <span className="min-w-0 flex-1 truncate">Search verses, hymns, media</span>
        <kbd className="flex h-8 shrink-0 items-center rounded-full bg-inset px-2.5 font-sans font-semibold">
          {MOD}K
        </kbd>
      </button>
      {/* Mounted only while the window is shut, so one library at a time
          drives the shared song search. */}
      {!browsing && (
        <LibraryView
          library={library}
          onChoose={choose}
          className="-mx-4 -mb-4 hidden border-t border-hairline [@container_search-piece_(min-height:16rem)]:flex"
        />
      )}
      <Dialog open={browsing} onOpenChange={setBrowsing}>
        <DialogContent className="flex h-[min(40rem,85vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
          <div className="flex shrink-0 flex-col gap-1 px-6 pt-5 pb-3">
            <DialogTitle className="font-display text-xl leading-[1.1]">Library</DialogTitle>
            <DialogDescription>
              Songs, media and slides to cue or add to the schedule.
            </DialogDescription>
          </div>
          <LibraryView
            library={library}
            onChoose={choose}
            className="flex border-t border-hairline"
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** The library tabs and the chosen library under them. */
function LibraryView({
  library,
  onChoose,
  className,
}: {
  library: Library
  onChoose: (next: Library) => void
  className?: string
}) {
  return (
    <div data-slot="search-library" className={cn("min-h-0 flex-1 flex-col", className)}>
      <Choice
        label="Library"
        value={library}
        options={LIBRARIES}
        onChange={onChoose}
        className="shrink-0 border-b border-hairline px-2 py-2"
      />
      {library === "songs" && <SongsTab />}
      {library === "media" && <MediaTab />}
      {library === "slides" && <PresentationsTab />}
    </div>
  )
}
