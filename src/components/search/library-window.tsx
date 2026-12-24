import { MediaTab } from "@/components/panels/media-tab"
import { PresentationsTab } from "@/components/panels/presentations-tab"
import { SongsTab } from "@/components/panels/songs-tab"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { library, useLibrary, type LibraryTab } from "@/search/library"
import { Choice } from "./parts"
import { pressSearchBox } from "./search-box-press"

const TABS: { value: LibraryTab; label: string }[] = [
  { value: "slides", label: "Slides" },
  { value: "songs", label: "Songs" },
  { value: "media", label: "Media" },
]

/** The Library window: slides, songs and media to cue or add to the schedule. Opens with ⌘L. */
export function LibraryWindow() {
  const { open } = useLibrary()
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? library.open() : library.close())}>
      <DialogContent
        flush
        onPointerDownOutside={pressSearchBox}
        className="flex h-[min(40rem,85vh)] flex-col sm:max-w-3xl"
      >
        <div className="flex shrink-0 flex-col gap-1 px-6 pt-5 pb-3">
          <DialogTitle className="font-display text-xl leading-[1.1]">Library</DialogTitle>
          <DialogDescription>
            Slides, songs and media to cue or add to the schedule.
          </DialogDescription>
        </div>
        <LibraryView className="flex border-t border-hairline" />
      </DialogContent>
    </Dialog>
  )
}

/** The library tabs and the chosen library under them. */
export function LibraryView({ className }: { className?: string }) {
  const { tab } = useLibrary()
  return (
    <div data-slot="search-library" className={cn("min-h-0 flex-1 flex-col", className)}>
      <Choice
        label="Library"
        value={tab}
        options={TABS}
        onChange={library.choose}
        className="shrink-0 border-b border-hairline px-2 py-2"
      />
      {tab === "songs" && <SongsTab />}
      {tab === "media" && <MediaTab />}
      {tab === "slides" && <PresentationsTab />}
    </div>
  )
}
