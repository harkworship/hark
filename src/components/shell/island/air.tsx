/** What is on air, or that the screen was lost. */
import type { ScheduleItem } from "@/types"
import type { SongSlideInfo } from "@/types/broadcast"
import { useIsland, island } from "@/engine/island"
import { cn } from "@/lib/utils"
import {
  isCleared,
  isHeld,
  isLogoUp,
  isOnAir,
  roomSees,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { roomKeptFrame, useOutputStore } from "@/stores/output-store"
import { useNdiFeeds } from "@/stores/ndi-store"
import { useFeedCarries } from "@/stores/reaches-room"
import { useUiStore } from "@/stores/ui-store"
import { useSummaryDeck, summaryPillFor } from "@/engine/summary-deck"

/** What a schedule item is called on the air pill. */
function itemLabel(item: ScheduleItem | null): string {
  if (!item) return ""
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/**
 * A lost room screen takes the pill's place, since what is on air may not be
 * showing. A lost stage screen sits beside the pill: the room still shows.
 */
export function AirOrLost() {
  const lost = useIsland((s) => s.screenLost)
  const live = lost?.screens.find((l) => l.screen === "live")
  const stage = lost?.screens.find((l) => l.screen === "stage")
  if (!lost || (!live && !stage)) return <AirPill />
  return (
    <span className="flex min-w-0 items-center gap-2">
      {live ? <LostPill label="Screen lost" name={live.name} open={lost.open} /> : <AirPill />}
      {stage && <LostPill label="Stage lost" name={stage.name} open={lost.open} compact={!!live} />}
    </span>
  )
}

function LostPill({
  label,
  name,
  open,
  compact = false,
}: {
  label: string
  name: string
  open: boolean
  /** Beside the room's lost pill: the name goes, so the row keeps its width. */
  compact?: boolean
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title={open ? "Hide details" : "Show details"}
      onClick={island.toggleScreenLost}
      className="flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap outline-none focus-visible:shadow-focus"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      {label}
      {compact ? (
        <span className="sr-only">{name}</span>
      ) : (
        <span className="max-w-40 truncate font-medium" title={name}>
          {name}
        </span>
      )}
    </button>
  )
}

/** "I Timothy 5:9-10 (KJV)" as the book, the chapter and verses, and the version. */
const VERSE_NAME = /^(.+?)( \d+:\d[\d:,\s–-]*)( \([^)]+\))?$/

/** "Amazing Grace · #14 · Verse 3" as the title, the number and the part. */
function songParts(name: string, song: SongSlideInfo | undefined): string[] | null {
  const part = song && ` · ${song.label}`
  if (!part || !name.endsWith(part)) return null
  const rest = name.slice(0, -part.length)
  const number = song.number != null ? ` · #${song.number}` : ""
  return rest.endsWith(number)
    ? [rest.slice(0, rest.length - number.length), number, part]
    : [rest, "", part]
}

/**
 * What is on air, by name. Short of room, a verse gives up its version, then
 * the end of its book name. The chapter and verse stay, since they are what
 * tells it from the next one. A song gives up its number, then the end of its
 * title, and keeps which verse it is. A long name is cut to keep the Service clock
 * up, and gets its room back when the clock has to go anyway.
 */
function AirName({
  name,
  song,
  className,
}: {
  name: string
  song?: SongSlideInfo
  className?: string
}) {
  const sung = songParts(name, song)
  if (sung) {
    const [title, number, part] = sung
    return (
      <span
        className={cn(
          "flex max-w-52 min-w-0 whitespace-pre group-data-[noversion]/row:max-w-48 group-[[data-cut]:not([data-noclock])]/row:max-w-31",
          className,
        )}
        title={name}
      >
        <span className="min-w-0 overflow-hidden text-ellipsis">{title}</span>
        {number && <span className="shrink-0 group-data-[noversion]/row:hidden">{number}</span>}
        <span className="max-w-full shrink-0 overflow-hidden text-ellipsis">{part}</span>
      </span>
    )
  }
  const verse = VERSE_NAME.exec(name)
  if (!verse)
    return (
      <span
        className={cn(
          "max-w-48 truncate group-[[data-cut]:not([data-noclock])]/row:max-w-31",
          className,
        )}
        title={name}
      >
        {name}
      </span>
    )
  const [, book, verses, version] = verse
  return (
    <span className={cn("flex max-w-64 min-w-0 whitespace-pre", className)} title={name}>
      <span className="min-w-0 overflow-hidden text-ellipsis group-[[data-cut]:not([data-noclock])]/row:max-w-14">
        {book}
      </span>
      <span className="shrink-0">{verses}</span>
      {version && <span className="shrink-0 group-data-[noversion]/row:hidden">{version}</span>}
    </span>
  )
}

/**
 * On air with what, off air, or blank with something held to come back. With
 * the words cleared the room still sees the background, so that is on air, and
 * so is the logo.
 * After this window reloads, Program is empty while the room screen can still
 * show the frame it had. That is not off air, so the pill says so in amber.
 * It says so only for that kept frame. Once the backend has taken a push
 * since, the pill follows Program.
 */
function AirPill() {
  const air = useBroadcastStore((s) => (roomSees(s) ? "on" : isHeld(s) ? "held" : "off"))
  const label = useBroadcastStore((s) => {
    const held = !isOnAir(s)
    if (held ? s.preBlackCountdown : s.programCountdown) return "Countdown"
    const verse = held ? s.preBlackProgram : s.program
    const media = held ? s.preBlackMedia : s.programMedia
    return verse?.reference ?? media?.name ?? null
  })
  const song = useBroadcastStore((s) =>
    isCleared(s) || isLogoUp(s) ? undefined : (isOnAir(s) ? s.program : s.preBlackProgram)?.song,
  )
  const liveTitle = useScheduleStore((s) => itemLabel(s.liveItem))
  const retained = useOutputStore(roomKeptFrame)
  // Main and its NDI feed are what the room sees. With both off, what was
  // taken reaches nobody, and red would say it does.
  const mainOn = useOutputStore((s) => s.outputOpen)
  // The feed draws verses and song words only.
  const feedRuns = useNdiFeeds((s) => s.audience.on || s.audience.unknown)
  const feedOn = useFeedCarries() && feedRuns
  const hasSlide = useBroadcastStore((s) => !!(s.programSlide ?? s.preBlackSlide))
  const cleared = useBroadcastStore(isCleared)
  const logo = useBroadcastStore(isLogoUp)
  const what = logo ? "Logo" : cleared ? "Words cleared" : (label ?? (hasSlide ? liveTitle : null))
  const onAirSlide = useBroadcastStore((s) => (isOnAir(s) ? (s.programSlide?.id ?? null) : null))
  const stale = useSummaryDeck((s) => s.stale)
  const summary = onAirSlide && !cleared ? summaryPillFor(onAirSlide, stale) : null

  if (air === "off" && retained) {
    return (
      <span
        role="group"
        aria-label="Still on room screen. Hark reloaded, and the room screen kept what was showing. Press Remove in On screen to take it off, or take something from Preview."
        title="Hark reloaded, and the room screen kept what was showing. Press Remove in On screen to take it off, or take something from Preview."
        className="flex h-9 items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap"
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
        Still on room screen
      </span>
    )
  }
  if (air === "off") {
    return (
      <span className="flex items-center gap-2 text-sm font-semibold text-text-2">
        <span aria-hidden className="size-2 rounded-full bg-off" />
        Off air
      </span>
    )
  }
  if (air === "held") {
    return (
      <span className="flex h-9 min-w-0 items-center gap-2 rounded-full border border-chalk px-3.5 text-sm font-semibold whitespace-nowrap group-data-[snug]/row:px-2.5">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-text-3 group-data-[snug]/row:hidden"
        />
        <span className="hidden text-text-3 group-data-[brief]/row:inline">Blank</span>
        <span className="text-text-3 group-data-[brief]/row:hidden">Screens blank</span>
        {what && (
          <span className="flex min-w-0">
            <AirName name={what} song={song} />
            <span className="group-data-[tight]/row:sr-only">&nbsp;is held</span>
          </span>
        )}
      </span>
    )
  }
  if (!mainOn && !feedOn) {
    const why = feedRuns
      ? "Main is off, and the NDI feed carries only verses and song words, so the room sees nothing. Turn Main on in Set up screens."
      : "Main and its NDI feed are off, so the room sees nothing. Turn Main on in Set up screens."
    return (
      <button
        type="button"
        aria-label={`Room screen off. ${what ? `${what} is taken. ` : ""}${why}`}
        title={why}
        onClick={() => useUiStore.getState().openScreens("main")}
        className="flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-full border-2 border-warning px-3.5 text-sm font-semibold whitespace-nowrap outline-none group-data-[snug]/row:px-2.5 focus-visible:shadow-focus"
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-warning group-data-[snug]/row:hidden"
        />
        <span className="hidden group-data-[brief]/row:inline">Screen off</span>
        <span className="group-data-[brief]/row:hidden">Room screen off</span>
        {what && <AirName name={what} song={song} className="font-medium text-text-2" />}
      </button>
    )
  }
  return (
    <span className="flex h-9 min-w-0 items-center gap-2 rounded-full bg-live px-3.5 text-sm font-semibold whitespace-nowrap text-on-live">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-on-live" />
      On air
      {summary ? (
        <span
          data-slot="summary-pill"
          className={
            stale
              ? "max-w-48 truncate rounded-full bg-warning px-2 py-0.5 text-xs font-semibold text-on-live"
              : "max-w-48 truncate font-medium"
          }
          title={summary}
        >
          {summary}
        </span>
      ) : (
        what && <AirName name={what} song={song} className="font-medium" />
      )}
    </span>
  )
}
