import { useState, useCallback, useMemo, useRef } from "react"
import { ArrowLeftIcon, MusicIcon, SearchIcon, ListPlusIcon, FolderInputIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { visibleHymnals } from "@/lib/hymnal-visibility"
import { songActions, useSongs } from "@/hooks/use-songs"
import { useSongStore } from "@/stores/song-store"
import {
  useBroadcastStore,
  useScheduleStore,
  scheduleActions,
  useLiveOnAir,
  previewHasSlide,
} from "@/stores"
import { slidesForItem } from "@/lib/schedule-slides"
import { ManageHymnalsDialog } from "@/components/panels/manage-hymnals-dialog"
import { pairSections } from "@/lib/hymn-pairing"
import { keepFocus, pickFocus } from "@/engine/keymap"

/** Select value for "All hymnals". Radix Select doesn't allow an empty string. */
const ALL_HYMNALS = "__all"

/**
 * Hymn library tab. Search by number or title, open a hymn, then click a stanza
 * to send it to the live output. It owns its search input and list, so the
 * search panel only has to mount it. The engine loads the hymnals and the
 * first list (src/engine/songs.ts), and opening the tab browses again, so
 * coming back to the desk keeps what was typed and what it found.
 */
export function SongsTab() {
  const { results, selectedSong, activeSectionIndex, search, loadSong, present } = useSongs()
  const hymnals = useSongStore((s) => s.hymnals)
  const selectedHymnal = useSongStore((s) => s.selectedHymnal)
  const familySibling = useSongStore((s) => s.familySibling)
  const displayMode = useSongStore((s) => s.displayMode)
  const [query, setQuery] = useState("")
  const searchField = useRef<HTMLInputElement>(null)
  const [hymnalPick] = useState(pickFocus)
  const [manageOpen, setManageOpen] = useState(false)
  // The list is empty until the first browse answers, which says nothing
  // about the library yet.
  const browsed = useSongStore((s) => s.listed)
  // Clicking a stanza only cues it. It turns red once Program shows it and
  // stops being red when the screen is blacked or cleared. Program keeps the
  // language it was taken in, so switching language here without a Take
  // leaves the stanza shown in another language off air.
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const onAir = useLiveOnAir()
  const shownMode = familySibling ? displayMode : "primary"
  const liveSectionIndex =
    onAir &&
    liveItem?.kind === "song" &&
    selectedSong &&
    liveItem.songId === selectedSong.id &&
    (liveItem.hymnalSlug ?? "sda") === selectedSong.hymnalSlug &&
    (liveItem.displayMode ?? "primary") === shownMode
      ? liveSlideIndex
      : -1

  // "In preview" follows the Preview frame, so Clear preview takes it off.
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  const cuedIndex = useScheduleStore((s) => s.cuedIndex)
  const cuedSlide = useMemo(
    () =>
      cuedItem?.kind === "song" &&
      selectedSong &&
      cuedItem.songId === selectedSong.id &&
      (cuedItem.hymnalSlug ?? "sda") === selectedSong.hymnalSlug &&
      (cuedItem.displayMode ?? "primary") === shownMode
        ? slidesForItem(cuedItem)[cuedIndex]
        : undefined,
    [cuedItem, cuedIndex, selectedSong, shownMode],
  )
  const previewSectionIndex = useBroadcastStore((s) => previewHasSlide(s, cuedSlide))
    ? cuedIndex
    : -1

  // Which sibling stanza goes with each primary stanza. It calls the same
  // function with the same inputs as the projection, so the two always agree.
  const paired = useMemo(
    () =>
      selectedSong && familySibling
        ? pairSections(selectedSong.sections, familySibling.sections)
        : null,
    [selectedSong, familySibling],
  )

  // The wait before searching lives in songActions, not here, so a search
  // still lands if the desk hides this tab first. The list then matches the
  // field when the tab shows again.
  const onQueryChange = (value: string) => {
    setQuery(value)
    songActions.searchTyped(value)
  }

  const clearSearch = () => {
    setQuery("")
    void search("")
  }

  // Uppercase language code for a hymnal slug, such as "TW" or "EN". Unknown
  // slugs get a generic label.
  const langOf = useCallback(
    (slug: string | undefined, fallback: string) => {
      const lang = hymnals.find((h) => h.slug === slug)?.language
      return lang ? lang.toUpperCase() : fallback
    },
    [hymnals],
  )

  const pickerHymnals = visibleHymnals(hymnals)

  return (
    <div className="flex min-h-0 flex-auto flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <Input
          ref={searchField}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search hymns by number or title..."
          className="h-7 flex-1 text-xs"
        />
        <Select
          value={selectedHymnal ?? ALL_HYMNALS}
          onValueChange={(v) => {
            const next = v === ALL_HYMNALS ? null : v
            useSongStore.getState().setSelectedHymnal(next)
            // A new scope closes any open song and searches now. That drops a
            // typed search still waiting, so it can't race this one.
            useSongStore.getState().setSelectedSong(null)
            void search(query)
          }}
        >
          <SelectTrigger
            {...hymnalPick.trigger}
            size="sm"
            className="h-7 w-[130px] shrink-0 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent {...hymnalPick.content}>
            {pickerHymnals.map((h) => (
              <SelectItem key={h.slug} value={h.slug} className="text-xs">
                <span className="truncate">
                  {h.name} ({h.songCount})
                </span>
              </SelectItem>
            ))}
            {pickerHymnals.length > 0 && <SelectSeparator />}
            <SelectItem value={ALL_HYMNALS} className="text-xs">
              All hymnals
            </SelectItem>
          </SelectContent>
        </Select>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setManageOpen(true)}
                aria-label="Manage hymnals"
              >
                <FolderInputIcon className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Manage hymnals</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <ManageHymnalsDialog open={manageOpen} onOpenChange={setManageOpen} />

      {selectedSong ? (
        <div className="min-h-0 grow basis-12 overflow-y-auto">
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-card px-3 py-2">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => useSongStore.getState().setSelectedSong(null)}
            >
              <ArrowLeftIcon className="size-3.5" />
            </Button>
            <h3 className="flex-1 truncate text-sm font-semibold text-foreground">
              {selectedSong.number != null ? `${selectedSong.number}. ` : ""}
              {selectedSong.title}
            </h3>
            {/* Language toggle, shown only when the hymn has a sibling in
                another language. Switching cues the active stanza again so
                Preview updates right away. Program changes on the next Take. */}
            {familySibling && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-border p-0.5">
                      {(
                        [
                          { mode: "primary", label: langOf(selectedSong.hymnalSlug, "Primary") },
                          {
                            mode: "secondary",
                            label: langOf(familySibling.hymnalSlug, "Secondary"),
                          },
                          { mode: "both", label: "Both" },
                        ] as const
                      ).map(({ mode, label }) => (
                        <Button
                          key={mode}
                          variant={displayMode === mode ? "secondary" : "ghost"}
                          size="sm"
                          className="h-6 px-2 text-[0.6875rem] font-medium"
                          onClick={() => {
                            useSongStore.getState().setDisplayMode(mode)
                            if (activeSectionIndex != null) present(activeSectionIndex)
                          }}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Display language</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-7 shrink-0 gap-1.5 text-xs"
              onClick={() => {
                const { displayMode, familySibling } = useSongStore.getState()
                useScheduleStore.getState().addSong(selectedSong, {
                  displayMode,
                  sibling: familySibling,
                })
                const added = useScheduleStore
                  .getState()
                  .items.find(
                    (i) =>
                      i.kind === "song" &&
                      i.songId === selectedSong.id &&
                      (i.hymnalSlug ?? "sda") === selectedSong.hymnalSlug,
                  )
                if (added) scheduleActions.selectItem(added.id)
              }}
            >
              <ListPlusIcon className="size-3.5" />
              Add to schedule
            </Button>
          </div>

          <div className="flex flex-col gap-2 p-2">
            {selectedSong.sections.map((section, idx) => (
              <button
                key={idx}
                onClick={() => present(idx)}
                onDoubleClick={() => {
                  present(idx)
                  scheduleActions.commitLive()
                }}
                className={cn(
                  "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                  idx === liveSectionIndex
                    ? "border-live bg-live/10"
                    : idx === previewSectionIndex
                      ? "border-sel-edge/50 bg-sel/10"
                      : "border-border hover:bg-control-hover",
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
                    {section.label}
                  </span>
                  {idx === liveSectionIndex ? (
                    <span className="text-[0.625rem] font-semibold tracking-wider text-live uppercase">
                      Live
                    </span>
                  ) : (
                    idx === previewSectionIndex && (
                      <span className="text-[0.625rem] font-semibold tracking-wider text-text-2 uppercase">
                        In preview
                      </span>
                    )
                  )}
                </div>
                {(() => {
                  const sibling = paired?.[idx]?.paired ?? null
                  // In secondary mode the panel shows the sibling's words, which is
                  // what projects. Stanzas without a counterpart show the primary text.
                  if (displayMode === "secondary" && sibling) {
                    return (
                      <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/80">
                        {sibling.text}
                      </p>
                    )
                  }
                  // In both mode the languages sit side by side with the primary on
                  // the left, like the projection's columns.
                  if (displayMode === "both" && sibling) {
                    return (
                      <div className="grid grid-cols-2 gap-3">
                        <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/80">
                          {section.text}
                        </p>
                        <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/80">
                          {sibling.text}
                        </p>
                      </div>
                    )
                  }
                  return (
                    <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/80">
                      {section.text}
                    </p>
                  )
                })()}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 grow basis-12 overflow-y-auto">
          {results.length === 0 && !browsed ? null : results.length === 0 ? (
            query.trim() ? (
              <EmptyState
                icon={SearchIcon}
                title={`Nothing found for “${query.trim()}”`}
                detail="Check the spelling or try another search."
                className="h-full"
              >
                <Button
                  onClick={() => {
                    // The button goes with the empty state. Focus moves to the
                    // search field, so the next Space is not Take.
                    if (searchField.current) keepFocus(searchField.current)
                    clearSearch()
                  }}
                >
                  Clear search
                </Button>
              </EmptyState>
            ) : (
              // Songs come from hymnals. Hark has no way to write a song by hand yet.
              <EmptyState
                icon={MusicIcon}
                title="No songs yet"
                detail="Import a hymnal and its songs appear here."
                className="h-full"
              >
                <Button onClick={() => setManageOpen(true)}>
                  <FolderInputIcon />
                  Import hymnal
                </Button>
              </EmptyState>
            )
          ) : (
            <div className="flex flex-col p-2">
              {results.map((song) => (
                <button
                  key={`${song.hymnalSlug}:${song.id}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(
                      "application/json",
                      JSON.stringify({
                        kind: "song",
                        hymnal: song.hymnalSlug,
                        id: song.id,
                      }),
                    )
                    e.dataTransfer.effectAllowed = "copy"
                  }}
                  onClick={() => loadSong(song.hymnalSlug, song.id)}
                  className="flex items-center gap-3 rounded-lg border border-transparent p-2.5 text-left transition-colors hover:bg-control-hover"
                >
                  <span className="w-8 shrink-0 text-right text-sm font-semibold text-primary tabular-nums">
                    {song.number ?? "-"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-foreground/90">{song.title}</span>
                    {/* With all hymnals selected, show which hymnal each result is from. */}
                    {selectedHymnal === null && song.collection && (
                      <span className="truncate text-[0.625rem] text-muted-foreground">
                        {song.collection}
                      </span>
                    )}
                  </span>
                  <MusicIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
