import { memo } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader, TITLE_GIVES_WAY } from "@/components/ui/panel-header"
import { BAND_SLIM_COLUMN, PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { RoomOffTag } from "@/components/ui/monitor"
import { Button } from "@/components/ui/button"
import { unlessOnControl } from "@/lib/double-click"
import { dragged, startDrag } from "@/lib/dragged"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import { notify } from "@/engine/notify"
import {
  BookOpenIcon,
  MusicIcon,
  ImageIcon,
  FilmIcon,
  PresentationIcon,
  XIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { addDeck, addMedia, sayAdded } from "@/search/actions"
import { search } from "@/search/store"
import { useScheduleStore, useBroadcastStore, scheduleActions, programShows } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import { useBibleStore } from "@/stores/bible-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { translationAbbrev } from "@/lib/verse-item"
import { visibleSlides } from "@/lib/presentation-migrate"
import { summaryDeck } from "@/engine/summary-deck"
import { clearSchedule } from "@/engine/undo-clear"
import { useCanAddSummary, useSummaryRowMeta } from "@/hooks/use-summary-deck"
import type { ScheduleItem, Song } from "@/types"

function itemLabel(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  if (item.kind === "presentation") return item.title
  return item.number != null ? `${item.number}. ${item.title}` : item.title
}

/** The row's first line (Figma "Title"). A hymn's number moves to the meta line. */
function itemTitle(item: ScheduleItem): string {
  return item.kind === "song" ? item.title : itemLabel(item)
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** "0:45" from seconds. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

/** The live and heard items each schedule box last scrolled to. Kept while it is off the desk. */
const seenBy = new WeakMap<HTMLElement, { live: string | null; heard: string | null }>()

/**
 * Scroll the live item, or the item just heard, into view when it changes.
 * A return to the desk only scrolls for a change made while away, so a list
 * the operator scrolled stays put. Stable, so it binds once per showing.
 */
function followSchedule(box: HTMLDivElement | null) {
  if (!box) return
  let frame = 0
  const scrollTo = (id: string | null) => {
    if (!id) return
    const idx = useScheduleStore.getState().items.findIndex((i) => i.id === id)
    box
      .querySelector(`[data-schedule-idx="${idx}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }
  const check = (s: { liveItem: ScheduleItem | null; highlightedId: string | null }) => {
    const seen = seenBy.get(box)
    const now = { live: s.liveItem?.id ?? null, heard: s.highlightedId }
    const live = now.live !== seen?.live
    const heard = now.heard !== seen?.heard
    // A queued scroll is dropped even when nothing differs from what was
    // seen, since A to B and back to A before the frame must not show B.
    cancelAnimationFrame(frame)
    if (!live && !heard) return
    // After React has painted the row. It only counts as seen once scrolled,
    // so a box hidden before the frame scrolls when it shows again.
    frame = requestAnimationFrame(() => {
      if (live) scrollTo(now.live)
      if (heard) scrollTo(now.heard)
      seenBy.set(box, now)
    })
  }
  check(useScheduleStore.getState())
  const off = useScheduleStore.subscribe(check)
  return () => {
    off()
    cancelAnimationFrame(frame)
  }
}

/** Memoised, since every Show and every row picked would draw the whole service again. */
const ScheduleRow = memo(function ScheduleRow({
  item,
  index,
  isActive,
  isLive,
  roomOff,
  isNext,
  isHighlighted,
}: {
  item: ScheduleItem
  index: number
  isActive: boolean
  isLive: boolean
  /** Live, while no screen is on to show it. */
  roomOff: boolean
  isNext: boolean
  isHighlighted: boolean
}) {
  const Icon =
    item.kind === "song"
      ? MusicIcon
      : item.kind === "media"
        ? item.media.kind === "video"
          ? FilmIcon
          : ImageIcon
        : item.kind === "presentation"
          ? PresentationIcon
          : BookOpenIcon
  // A deck counts the slides it airs now, from the library copy when there is one.
  const deckSlides = usePresentationStore((s) =>
    item.kind === "presentation"
      ? (s.items.find((p) => p.id === item.presentationId)?.slides ?? item.slides)
      : null,
  )
  // The translation the slide labels the words with. Read through the store
  // so the meta updates once the translation list loads.
  const translation = useBibleStore(() =>
    item.kind === "scripture"
      ? translationAbbrev(item.verses[0]?.translation_id, item.translation)
      : undefined,
  )
  const summary = useSummaryRowMeta(item.kind === "presentation" ? item.presentationId : null)
  const meta: { text: string; title?: string } =
    summary ?? itemMeta(item, deckSlides ? visibleSlides(deckSlides).length : 0, translation)

  return (
    <div
      data-schedule-idx={index}
      data-live={(isLive && !roomOff) || undefined}
      draggable
      onDragStart={(e) => startDrag(e, { kind: "row", id: item.id })}
      onDrop={(e) => {
        const what = dragged(e)
        if (what?.kind === "row") useScheduleStore.getState().moveItem(what.id, index)
      }}
      onClick={() =>
        summary && item.kind === "presentation"
          ? summaryDeck.cueDeck(item.presentationId)
          : scheduleActions.selectItem(item.id)
      }
      onDoubleClick={unlessOnControl(() => {
        // A summary row takes the point a click cued, never point 1 again.
        if (summary && item.kind === "presentation") {
          summaryDeck.cueDeck(item.presentationId)
          scheduleActions.commitLive()
        } else scheduleActions.takeItem(item.id)
      })}
      className={cn(
        // Figma "Schedule row": 52 tall, 6/12 padding, 12 gap, radius 14. The
        // selected and heard strokes are inset rings, so the row stays 52.
        "group flex h-13 shrink-0 cursor-pointer items-center gap-3 rounded-md px-3 py-1.5 text-text transition-colors",
        isActive ? "bg-sel inset-ring-2 inset-ring-sel-edge" : "hover:bg-inset",
        // Hearing is Glacier. A heard row stays still so its text keeps full
        // contrast. Only the Glacier dot pulses.
        isHighlighted && cn("inset-ring-2 inset-ring-hear/50", !isActive && "bg-hear/15"),
      )}
    >
      <Icon className={cn("size-5 shrink-0", isActive && "text-sel-text")} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "truncate text-sm leading-[1.3] font-semibold",
            isActive ? "text-sel-text" : "text-text",
          )}
        >
          {itemTitle(item)}
        </span>
        <span
          className={cn(
            "truncate text-sm leading-[1.4]",
            isActive ? "text-sel-muted" : "text-text-2",
          )}
          title={meta.title}
        >
          {summary?.dot && (
            <span
              data-slot="summary-dot"
              aria-hidden
              className={cn(
                "mr-1.5 inline-block size-1.5 rounded-full align-middle",
                summary.dot === "glacier" ? "bg-hear" : "bg-warning",
              )}
            />
          )}
          {meta.text}
          {item.source !== "manual" && (
            <>
              {" · "}
              <span data-slot="ai-mark" title="Added by Hark">
                AI
              </span>
            </>
          )}
        </span>
      </div>
      <div className="flex shrink-0 items-center">
        {isHighlighted && !isLive && (
          <span
            data-slot="heard-dot"
            className="mr-2 size-1.5 shrink-0 animate-pulse rounded-full bg-hear"
          />
        )}
        {roomOff ? (
          // Amber can't be read on the light fill of a selected row.
          <RoomOffTag brief className={isActive ? "bg-control" : undefined} />
        ) : isLive ? (
          <Badge variant="live" data-slot="on-air-tag" className="forced-color-adjust-none">
            On air
          </Badge>
        ) : (
          isNext && <Badge data-slot="next-tag">Next</Badge>
        )}
        {/* Takes no room until the pointer or focus is in the row. */}
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(
            "w-0 shrink-0 overflow-hidden group-focus-within:ml-1 group-focus-within:w-6 group-hover:ml-1 group-hover:w-6",
            REVEAL_IN_ROW,
            isActive && "text-sel-text hover:bg-sel-text/10 active:bg-sel-text/15",
          )}
          aria-label={`Remove ${itemLabel(item)}`}
          onClick={(e) => {
            e.stopPropagation()
            useScheduleStore.getState().removeItem(item.id)
          }}
        >
          <XIcon className="size-3" />
        </Button>
      </div>
    </div>
  )
})

/**
 * The row's second line (Figma "Meta"): the kind, then one fact about it,
 * e.g. "Hymn 108 · 4 verses", "Slides · 4", "Scripture · KJV", "Video · 0:45".
 */
function itemMeta(
  item: ScheduleItem,
  deckSlides: number,
  translation: string | undefined,
): { text: string; title?: string } {
  if (item.kind === "scripture") {
    return { text: translation ? `Scripture · ${translation}` : "Scripture" }
  }
  if (item.kind === "song") {
    const hymn = item.number != null ? `Hymn ${item.number}` : "Hymn"
    const verses = item.sections.filter((s) => s.kind === "verse").length
    return { text: verses > 0 ? `${hymn} · ${plural(verses, "verse")}` : hymn }
  }
  if (item.kind === "presentation") {
    return deckSlides === 0
      ? { text: "Slides · All hidden", title: "Every slide is hidden" }
      : { text: `Slides · ${deckSlides}` }
  }
  const { media } = item
  if (media.kind === "image") return { text: "Image" }
  // Only a trimmed video knows its length without loading the file.
  return media.outPoint != null
    ? { text: `Video · ${clock(media.outPoint - (media.inPoint ?? 0))}` }
    : { text: "Video" }
}

/** Add a song dragged from the library, which gives only its hymnal and id. */
async function addDroppedSong(hymnal: string, id: number) {
  let why = "It isn't in the library any more."
  try {
    const song = await invoke<Song | null>("get_song", { hymnal, id })
    if (song) {
      const { items, addSong } = useScheduleStore.getState()
      addSong(song)
      return sayAdded(song.title, items.length)
    }
  } catch (e) {
    why = String(e)
  }
  notify.error("Couldn't add that song", { id: "song-load", detail: why })
}

/** Files go through the Library, which keeps its own copy of them. */
function refuseFiles(files: File[]) {
  const one = files.length === 1
  notify.error(`Hark can't add ${one ? files[0]!.name : `${files.length} files`} to the schedule`, {
    id: "schedule-files",
    detail: `${one ? "" : `${files.map((f) => f.name).join(", ")}. `}Drop pictures and videos on Media in the Library, and .pptx or .harkpres decks on Slides. Then add them from there.`,
  })
}

/** Something from the Library let go over the schedule. A row is placed by the row it lands on. */
function addDropped(e: React.DragEvent) {
  const what = dragged(e)
  if (!what) {
    const files = Array.from(e.dataTransfer.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    return refuseFiles(files)
  }
  e.preventDefault()
  if (what.kind === "media") addMedia(what.media)
  // The library list only has a summary, so the full song is fetched.
  if (what.kind === "song") void addDroppedSong(what.hymnal, what.id)
  if (what.kind === "presentation") {
    const deck = usePresentationStore.getState().items.find((i) => i.id === what.id)
    if (deck) addDeck(deck)
  }
}

export function SchedulePanel() {
  const items = useScheduleStore((s) => s.items)
  const canAddSummary = useCanAddSummary()
  const activeItemId = useScheduleStore((s) => s.activeItemId)
  const liveItemId = useScheduleStore((s) => s.liveItem?.id ?? null)
  // A row is red only while Program shows its current content. Detection can
  // refine a taken verse in place, which keeps the id but not the words.
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  const liveRow = items.find((i) => i.id === liveItemId) ?? null
  const liveRowOnAir = useBroadcastStore((s) =>
    programShows(s, liveRow, liveSlideIndex, gapSlideId),
  )
  const reachesRoom = useReachesRoom()
  const highlightedId = useScheduleStore((s) => s.highlightedId)
  // "Next" marks the row loaded in Preview. Clear preview empties the frame
  // and keeps the cue, so it counts only while Preview holds something.
  const cuedId = useScheduleStore((s) => s.cuedItem?.id ?? null)
  const previewHolds = useBroadcastStore(
    (s) => s.preview !== null || s.previewMedia !== null || s.previewSlide !== null,
  )

  return (
    <div data-slot="schedule-panel" className={cn(PIECE_SHELL, BAND_SLIM_COLUMN)}>
      <PanelHeader
        title="Schedule"
        // With items, a short slim strip gives the title's width to them. Empty,
        // the title stays beside the plus so the piece still says what it is.
        className={items.length > 0 ? TITLE_GIVES_WAY : undefined}
        menu={
          <>
            <DropdownMenuItem onSelect={() => search.openFinder()}>
              <PlusIcon />
              Add item
            </DropdownMenuItem>
            {canAddSummary && (
              <DropdownMenuItem onSelect={() => summaryDeck.add()}>
                <PresentationIcon />
                Add sermon summary
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={items.length === 0} onSelect={clearSchedule}>
              <Trash2Icon />
              Clear schedule
            </DropdownMenuItem>
          </>
        }
      />

      {/* A tiny band still has room under the header for a row or Add item. */}
      <div
        ref={followSchedule}
        className="min-h-0 flex-1 overflow-y-auto piece-band:piece-tiny:block!"
        onDragOver={(e) => e.preventDefault()}
        onDrop={addDropped}
      >
        <div className={cn("flex flex-col gap-0.5", items.length === 0 && "h-full")}>
          {items.length === 0 && (
            <EmptyState
              object="schedule"
              title="Nothing planned yet"
              detail="Add scripture, songs and slides in the order you will use them."
            >
              {/* Beside the header in a strip under 304px wide, only the plus fits. */}
              <Button
                onClick={() => search.openFinder()}
                className="[@container_piece_(max-height:104px)_and_(max-width:304px)]:aspect-square [@container_piece_(max-height:104px)_and_(max-width:304px)]:px-0!"
              >
                <PlusIcon />
                <span className="[@container_piece_(max-height:104px)_and_(max-width:304px)]:sr-only">
                  Add item
                </span>
              </Button>
            </EmptyState>
          )}
          {items.map((item, idx) => (
            <ScheduleRow
              key={item.id}
              item={item}
              index={idx}
              isActive={item.id === activeItemId}
              isLive={liveRowOnAir && item === liveRow}
              roomOff={!reachesRoom && liveRowOnAir && item === liveRow}
              isNext={previewHolds && item.id === cuedId && !(liveRowOnAir && item === liveRow)}
              isHighlighted={item.id === highlightedId}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
