import {
  BookOpenIcon,
  ImageIcon,
  LibraryIcon,
  MusicIcon,
  PresentationIcon,
  SearchIcon,
} from "lucide-react"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { cn } from "@/lib/utils"
import { library, useLibrary } from "@/search/library"
import { search } from "@/search/store"
import { LibraryView } from "./library-window"

/**
 * The Search piece on a desk (Figma "Search"): the title and More, then the
 * field. The field opens the finder on All. Its chip shows the find key, which opens
 * the finder on Songs and swaps it to All from there. More also opens the
 * Bible picker and the Library window (⌘L). A piece made taller on a desk
 * shows the libraries under the field as well.
 */
export function SearchPiece() {
  const browsing = useLibrary().open
  const findKey = useKeyLabel("findSong")
  const libraryKey = useKeyLabel("openLibrary")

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
              <kbd className="ml-auto font-sans text-xs text-text-3">{findKey}</kbd>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => search.openPicker()}>
              <BookOpenIcon />
              Choose a Bible verse
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => library.open("slides")}>
              <LibraryIcon />
              Library
              <kbd className="ml-auto font-sans text-xs text-text-3">{libraryKey}</kbd>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => library.open("slides")}>
              <PresentationIcon />
              Browse slides
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => library.open("songs")}>
              <MusicIcon />
              Browse songs
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => library.open("media")}>
              <ImageIcon />
              Browse media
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
          {findKey}
        </kbd>
      </button>
      {/* Mounted only while the window is shut, so one library at a time
          drives the shared song search. */}
      {!browsing && (
        <LibraryView className="-mx-4 -mb-4 hidden border-t border-hairline [@container_search-piece_(min-height:16rem)]:flex" />
      )}
    </div>
  )
}
