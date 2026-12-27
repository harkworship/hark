import { memo, useMemo, useRef, useState } from "react"
import { ArrowLeftIcon, MusicIcon, SearchIcon, ListPlusIcon, FolderInputIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { doublePress } from "@/lib/double-click"
import { startDrag } from "@/lib/dragged"
import { cn, SKIP_OUT_OF_VIEW, TALL_HIT } from "@/lib/utils"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import type { ScheduleSlide } from "@/types/schedule"
import { visibleHymnals } from "@/lib/hymnal-visibility"
import { sayAdded, songIn } from "@/search/actions"
import { closeSong, openSong, presentSlide, songActions } from "@/search/songs"
import { isCleared } from "@/stores/broadcast-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import {
  useBroadcastStore,
  useScheduleStore,
  scheduleActions,
  useLiveOnAir,
  previewHasSlide,
  programHasSlide,
} from "@/stores"
import { slidesForItem } from "@/lib/schedule-slides"
import { useSlideFit } from "@/hooks/use-slide-fit"
import { ManageHymnalsDialog } from "@/components/panels/manage-hymnals-dialog"
import { songSlides } from "@/stores/schedule-store"
import { keepFocus, pickFocus } from "@/engine/key-focus"

/** Select value for "All hymnals". Radix Select doesn't allow an empty string. */
const ALL_HYMNALS = "__all"

/**
 * Hymn library tab. Search by number or title, open a hymn, then click a stanza
 * to send it to the live output. It owns its search input and list, so the
 * search panel only has to mount it. The engine loads the hymnals and the
 * first list (src/engine/songs.ts). The words typed live beside the songs they
 * found in the song store, so the field and the list agree wherever the tab
 * opens.
 */
export function SongsTab() {
  const selectedSong = useSongStore((s) => s.selectedSong)
  const searchField = useRef<HTMLInputElement>(null)
  const [manageOpen, setManageOpen] = useState(false)

  return (
    <div className="flex min-h-0 flex-auto flex-col">
      <HymnalSearch field={searchField} onManage={() => setManageOpen(true)} />
      <ManageHymnalsDialog open={manageOpen} onOpenChange={setManageOpen} />
      <div className="min-h-0 grow basis-12 overflow-y-auto">
        {selectedSong ? (
          <OpenSong song={selectedSong} />
        ) : (
          <SongList
            onClear={() => {
              // The button goes with the empty state. Focus moves to the
              // search field, so the next Space is not Take.
              if (searchField.current) keepFocus(searchField.current)
              void songActions.search("")
            }}
            onLookInAll={() => {
              if (searchField.current) keepFocus(searchField.current)
              useSongStore.getState().setSelectedHymnal(null)
              void songActions.refresh()
            }}
            onImport={() => setManageOpen(true)}
            onRetry={() => {
              // This button goes too, once the songs are back.
              if (searchField.current) keepFocus(searchField.current)
              void songActions.refresh()
            }}
          />
        )}
      </div>
    </div>
  )
}

/** The search field, the hymnal to search in, and the way to manage hymnals. */
function HymnalSearch({
  field,
  onManage,
}: {
  field: React.Ref<HTMLInputElement>
  onManage: () => void
}) {
  const query = useSongStore((s) => s.query)
  // The wait before searching lives in songActions, not here, so a search
  // still lands if the desk hides this tab first. The list then matches the
  // field when the tab shows again.
  const onQueryChange = (value: string) => {
    // Typing asks for the list, so an open song gives way to it.
    closeSong()
    songActions.searchTyped(value)
  }

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-2">
      {/* The label fills the row's height, so a press beside the field lands in it. */}
      <label className="-my-1 flex flex-1 items-center gap-2 py-1">
        <SearchIcon aria-hidden className="size-3.5 shrink-0 text-text-3" />
        <Input
          ref={field}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          aria-label="Search hymns by number or title"
          placeholder="Search hymns by number or title..."
          className="h-7 flex-1 text-xs"
        />
      </label>
      <HymnalSelect />
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className={TALL_HIT}
              onClick={onManage}
              aria-label="Manage hymnals"
            >
              <FolderInputIcon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Manage hymnals</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
}

function HymnalSelect() {
  const hymnals = useSongStore((s) => s.hymnals)
  const hymnalsOff = useSettingsStore((s) => s.hymnalsOff)
  const selectedHymnal = useSongStore((s) => s.selectedHymnal)
  const [hymnalPick] = useState(pickFocus)
  const pickerHymnals = visibleHymnals(hymnals, hymnalsOff)
  return (
    <Select
      value={selectedHymnal ?? ALL_HYMNALS}
      onValueChange={(v) => {
        const next = v === ALL_HYMNALS ? null : v
        useSongStore.getState().setSelectedHymnal(next)
        // A new scope closes any open song and searches now. That drops a
        // typed search still waiting, so it can't race this one.
        closeSong()
        void songActions.refresh()
      }}
    >
      <SelectTrigger
        {...hymnalPick.trigger}
        size="sm"
        className={cn(TALL_HIT, "h-7 max-w-[220px] min-w-[130px] shrink-0 text-xs")}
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
  )
}

/** Which slides an open song has, and which of them Preview and the room show. */
function useOpenSong(song: Song) {
  const familySibling = useSongStore((s) => s.familySibling)
  const displayMode = useSongStore((s) => s.displayMode)
  // Clicking a stanza only cues it. It turns red once Program shows it and
  // stops being red when the screen is blacked or cleared. Program keeps the
  // language it was taken in, so switching language here without a Take
  // leaves the stanza shown in another language off air.
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const onAir = useLiveOnAir()
  const shownMode = familySibling ? displayMode : "primary"
  const liveIsShown =
    onAir &&
    liveItem?.kind === "song" &&
    liveItem.songId === song.id &&
    (liveItem.hymnalSlug ?? "sda") === song.hymnalSlug &&
    (liveItem.displayMode ?? "primary") === shownMode

  // The song's slides, built by the same function as the output with the same
  // inputs, so a click cues the slide it shows and the language modes agree.
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))
  const fit = useSlideFit()

  // "In preview" follows the Preview frame, so Clear preview takes it off.
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  const cuedIndex = useScheduleStore((s) => s.cuedIndex)
  const cuedSlide = useMemo(
    () =>
      cuedItem?.kind === "song" &&
      cuedItem.songId === song.id &&
      (cuedItem.hymnalSlug ?? "sda") === song.hymnalSlug &&
      (cuedItem.displayMode ?? "primary") === shownMode
        ? slidesForItem(cuedItem, undefined, songTheme, fit)[cuedIndex]
        : undefined,
    [cuedItem, cuedIndex, song, shownMode, songTheme, fit],
  )
  const previewSectionIndex = useBroadcastStore((s) => previewHasSlide(s, cuedSlide))
    ? cuedIndex
    : -1

  const slides = useMemo(
    () => songSlides(song, { displayMode, sibling: familySibling }, songTheme, fit),
    [song, familySibling, displayMode, songTheme, fit],
  )
  // The live cursor can sit on a slide the room hasn't seen, when the hymn was
  // split again after it went up and its words now span two slides. The slide
  // is only red while On screen holds its words.
  const liveSectionIndex = useBroadcastStore((s) =>
    liveIsShown && programHasSlide(s, slides[liveSlideIndex]) ? liveSlideIndex : -1,
  )
  return { slides, liveSectionIndex, previewSectionIndex }
}

/** One song, stanza by stanza. A click cues a stanza, a double click shows it. */
function OpenSong({ song }: { song: Song }) {
  const familySibling = useSongStore((s) => s.familySibling)
  const { slides, liveSectionIndex, previewSectionIndex } = useOpenSong(song)
  const roomOff = !useReachesRoom()
  const cleared = useBroadcastStore(isCleared)
  const again = useScheduleStore((s) => songIn(s.items, song))
  return (
    <>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-hairline bg-surface px-3 py-2">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Back to the songs"
          className="relative after:absolute after:-inset-1.5"
          onClick={closeSong}
        >
          <ArrowLeftIcon className="size-3.5" />
        </Button>
        <h3 className="flex-1 truncate text-sm font-semibold text-text">
          {song.number != null ? `${song.number}. ` : ""}
          {song.title}
        </h3>
        {familySibling && <LanguageToggle song={song} sibling={familySibling} />}
        <Button
          variant="outline"
          size="sm"
          className={cn(TALL_HIT, "h-7 shrink-0 gap-1.5 text-xs")}
          // The second press of a double click is a slip, not another copy.
          onClick={(e) => e.detail < 2 && addToSchedule(song, again)}
        >
          <ListPlusIcon className="size-3.5" />
          {again ? "Add again" : "Add to schedule"}
        </Button>
      </div>
      <div className="flex flex-col gap-2 p-2">
        {slides.map((slide, idx) => (
          <StanzaButton
            key={slide.id}
            slide={slide}
            live={idx === liveSectionIndex}
            roomOff={roomOff}
            cleared={cleared}
            inPreview={idx === previewSectionIndex}
            onCue={() => presentSlide(idx)}
          />
        ))}
      </div>
    </>
  )
}

function StanzaButton({
  slide,
  live,
  roomOff,
  cleared,
  inPreview,
  onCue,
}: {
  slide: ScheduleSlide
  live: boolean
  /** No screen is on, so a live stanza is amber and not red. */
  roomOff: boolean
  /** The words are cleared, so a live stanza is not red: the room does not see it. */
  cleared: boolean
  inPreview: boolean
  onCue: () => void
}) {
  return (
    <button
      onClick={onCue}
      onDoubleClick={doublePress(() => {
        onCue()
        scheduleActions.commitLive()
      })}
      className={cn(
        "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
        live
          ? roomOff
            ? "border-warning bg-warning/10"
            : cleared
              ? "border-off"
              : "border-live bg-live/10"
          : inPreview
            ? "border-sel-edge/50 bg-sel/10"
            : "border-hairline hover:bg-control-hover",
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-2xs font-medium tracking-wider text-text-3 uppercase">
          {slide.label}
        </span>
        {live ? (
          <span
            title={roomOff ? ROOM_OFF_WHY : undefined}
            className={cn(
              "text-2xs font-semibold tracking-wider uppercase",
              roomOff ? "text-warning" : cleared ? "text-text-2" : "text-live",
            )}
          >
            {roomOff ? "Screen off" : cleared ? "Cleared" : "Live"}
          </span>
        ) : (
          inPreview && (
            <span className="text-2xs font-semibold tracking-wider text-text-2 uppercase">
              In preview
            </span>
          )
        )}
      </div>
      <SlideWords slide={slide} />
    </button>
  )
}

/** The language of a hymnal, such as "TW" or "EN", or a generic name for an unknown one. */
function langOf(hymnals: HymnalInfo[], slug: string | undefined, fallback: string) {
  const lang = hymnals.find((h) => h.slug === slug)?.language
  return lang ? lang.toUpperCase() : fallback
}

/**
 * Shown only when the hymn has a sibling in another language. Switching cues
 * the active stanza again so Preview updates right away. Program changes on
 * the next Take.
 */
function LanguageToggle({ song, sibling }: { song: Song; sibling: Song }) {
  const hymnals = useSongStore((s) => s.hymnals)
  const displayMode = useSongStore((s) => s.displayMode)
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            role="group"
            aria-label="Display language"
            className="flex shrink-0 items-center gap-0.5 rounded-md border border-hairline p-0.5"
          >
            {(
              [
                { mode: "primary", label: langOf(hymnals, song.hymnalSlug, "Primary") },
                {
                  mode: "secondary",
                  label: langOf(hymnals, sibling.hymnalSlug, "Secondary"),
                },
                { mode: "both", label: "Both" },
              ] as const
            ).map(({ mode, label }) => (
              <Button
                key={mode}
                aria-pressed={displayMode === mode}
                variant={displayMode === mode ? "selected" : "ghost"}
                size="sm"
                className={cn(TALL_HIT, "h-6 px-2 text-2xs font-medium")}
                onClick={() => {
                  const { activeSectionIndex, setDisplayMode } = useSongStore.getState()
                  setDisplayMode(mode)
                  if (activeSectionIndex != null) presentSlide(activeSectionIndex)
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
  )
}

/** Put the song in the schedule as it is shown here. `again` adds one more copy. */
function addToSchedule(song: Song, again: boolean) {
  const { displayMode, familySibling } = useSongStore.getState()
  const { items, addSong } = useScheduleStore.getState()
  addSong(song, { displayMode, sibling: familySibling, again })
  sayAdded(song.title, items.length)
}

/** What the search found, or why there is nothing to show. */
function SongList({
  onClear,
  onLookInAll,
  onImport,
  onRetry,
}: {
  onClear: () => void
  onLookInAll: () => void
  onImport: () => void
  onRetry: () => void
}) {
  const results = useSongStore((s) => s.results)
  const selectedHymnal = useSongStore((s) => s.selectedHymnal)
  // The list is empty until the first browse answers, which says nothing
  // about the library yet.
  const browsed = useSongStore((s) => s.listed)
  const failed = useSongStore((s) => s.failed)
  // Not the words in the field, which may still wait for their answer.
  const answered = useSongStore((s) => s.answered)
  if (failed) {
    return (
      <EmptyState
        object="song"
        title="Hark couldn't search the songs"
        detail="Your songs are still there. Try the search again."
        className="h-full"
      >
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </EmptyState>
    )
  }
  if (results.length === 0) {
    return browsed ? (
      <NoSongs
        words={answered.trim()}
        onClear={onClear}
        onLookInAll={onLookInAll}
        onImport={onImport}
      />
    ) : null
  }
  // With all hymnals selected, show which hymnal each result is from.
  return <SongRows songs={results} showHymnal={selectedHymnal === null} />
}

/** The rows, up to 2,000 of them, so a typed letter leaves them alone until the search answers. */
const SongRows = memo(function SongRows({
  songs,
  showHymnal,
}: {
  songs: SongSummary[]
  showHymnal: boolean
}) {
  return (
    <div className="flex flex-col p-2">
      {songs.map((song) => (
        <SongRow key={`${song.hymnalSlug}:${song.id}`} song={song} showHymnal={showHymnal} />
      ))}
    </div>
  )
})

function NoSongs({
  words,
  onClear,
  onLookInAll,
  onImport,
}: {
  words: string
  onClear: () => void
  onLookInAll: () => void
  onImport: () => void
}) {
  const hymnals = useSongStore((s) => s.hymnals)
  const hymnalsOff = useSettingsStore((s) => s.hymnalsOff)
  const selectedHymnal = useSongStore((s) => s.selectedHymnal)
  const choices = visibleHymnals(hymnals, hymnalsOff)
  // The one hymnal it looked in, while there are others to look in.
  const only = choices.length > 1 && choices.find((h) => h.slug === selectedHymnal)
  return words ? (
    <EmptyState
      object="found"
      title={`Nothing found for “${words}”`}
      detail={
        only
          ? `This looked in ${only.name} only. Check the spelling, or look in All.`
          : "Check the spelling or try another search."
      }
      className="h-full"
    >
      <div className="flex flex-wrap justify-center gap-2">
        {only && <Button onClick={onLookInAll}>Look in All</Button>}
        <Button variant={only ? "secondary" : "default"} onClick={onClear}>
          Clear search
        </Button>
      </div>
    </EmptyState>
  ) : (
    // Songs come from hymnals. Hark has no way to write a song by hand yet.
    <EmptyState
      object="song"
      title="No songs yet"
      detail="Import a hymnal and its songs appear here."
      className="h-full"
    >
      <Button onClick={onImport}>
        <FolderInputIcon />
        Import hymnal
      </Button>
    </EmptyState>
  )
}

function SongRow({ song, showHymnal }: { song: SongSummary; showHymnal: boolean }) {
  return (
    <button
      draggable
      onDragStart={(e) => startDrag(e, { kind: "song", hymnal: song.hymnalSlug, id: song.id })}
      onClick={() => void openSong(song.hymnalSlug, song.id)}
      className={cn(
        "flex items-center gap-3 rounded-lg border border-transparent p-2.5 text-left transition-colors hover:bg-control-hover",
        SKIP_OUT_OF_VIEW,
        // How tall the words of a row not drawn yet are, so the scroll bar is right.
        showHymnal
          ? "[contain-intrinsic-height:auto_36px]"
          : "[contain-intrinsic-height:auto_20px]",
      )}
    >
      <span className="w-8 shrink-0 text-right text-sm font-semibold text-action tabular-nums">
        {song.number ?? "-"}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-text/90">{song.title}</span>
        {showHymnal && song.collection && (
          <span className="truncate text-2xs text-text-3">{song.collection}</span>
        )}
      </span>
      <MusicIcon className="size-3.5 shrink-0 text-text-3" />
    </button>
  )
}

/** A slide's words in the Songs panel, laid out like the projection. */
function SlideWords({ slide }: { slide: ScheduleSlide }) {
  const info = slide.render.song
  const text = (segs: { text: string }[]) => segs.map((x) => x.text).join("\n")
  if (info?.kind === "title") {
    return (
      <p className="text-sm leading-relaxed text-text/80">
        {info.number != null ? `Hymn ${info.number} · ` : ""}
        {info.title}
      </p>
    )
  }
  // In both mode the languages sit side by side with the primary on the left.
  if (slide.render.secondary) {
    return (
      <div className="grid grid-cols-2 gap-3">
        <p className="text-sm leading-relaxed whitespace-pre-line text-text/80">
          {text(slide.render.segments)}
        </p>
        <p className="text-sm leading-relaxed whitespace-pre-line text-text/80">
          {text(slide.render.secondary.segments)}
        </p>
      </div>
    )
  }
  return (
    <p className="text-sm leading-relaxed whitespace-pre-line text-text/80">
      {text(slide.render.segments)}
    </p>
  )
}
