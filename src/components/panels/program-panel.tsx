import { mainSwitch } from "@/engine/main-switch"
import { summaryLabel, useSummaryDeck } from "@/engine/summary-deck"
import { staleNote } from "@/lib/summary-points"
import { cn } from "@/lib/utils"
import { PanelHeader } from "@/components/ui/panel-header"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import {
  CIRCLE_DARK,
  Monitor,
  MONITOR_CONTENT,
  MONITOR_CONTROLS,
  MONITOR_HEADER,
  MONITOR_SHELL,
  OnAirTag,
  RoomOffTag,
} from "@/components/ui/monitor"
import { useBroadcastStore, useScheduleStore } from "@/stores"
import { isLogoUp, isOnAir, roomSees } from "@/stores/broadcast-store"
import { programShowsItem } from "@/stores/schedule-store"
import { roomKeptFrame, roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { isNonWide } from "@/lib/screen-geometry"
import { totalClickSteps } from "@/lib/element-builds"
import { visibleSlides } from "@/lib/presentation-migrate"
import { slidesForItem } from "@/lib/schedule-slides"
import { useRoomPicture } from "@/hooks/use-room-picture"
import { useSlideFit } from "@/hooks/use-slide-fit"
import { transitionDurationSeconds } from "@/lib/transition"
import { placeOf } from "./slide-strip/parts"
import { useCoverNote, useHeldNote } from "./slide-strip/sides"
import { MonitorIcon, MonitorOffIcon, XIcon } from "lucide-react"

/** Turning Main off asks first, and the Screens menu holds the question. */
function switchMain(on: boolean) {
  mainSwitch.change(on)
  if (mainSwitch.isAsking()) useUiStore.getState().openScreensMenu()
}

/**
 * Program shows what is on the live output window. Only `take()` and
 * `clearProgram()` change it. Turning the main screen on shows the fullscreen
 * window, and Blank blacks it out without closing it.
 */
export function ProgramPanel() {
  const picture = useRoomPicture()
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))
  const program = useBroadcastStore((s) => s.program)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programBackgroundKey = useBroadcastStore((s) => s.programBackgroundKey)
  const programForegroundKey = useBroadcastStore((s) => s.programForegroundKey)
  const programTransition = useBroadcastStore((s) => s.programTransition)
  const programBuildStep = useBroadcastStore((s) => s.programBuildStep)

  const onAir = useBroadcastStore(isOnAir)
  const logo = useBroadcastStore(isLogoUp)
  const seen = useBroadcastStore(roomSees)

  const liveItem = useScheduleStore((s) => s.liveItem)
  // The live item stays as the cursor under a countdown or anything else shown
  // from outside the schedule, and none of its slides is on screen then.
  const itemOnAir = useBroadcastStore((s) => programShowsItem(s, liveItem))
  const fit = useSlideFit()
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  // A live slide the deck no longer shows leaves a gap. The counter then names
  // no place, since the cursor is not on air.
  const inGap = useScheduleStore((s) => s.liveGap !== null)
  const songSlides =
    liveItem?.kind === "song" ? slidesForItem(liveItem, undefined, songTheme, fit) : null
  const liveSlideCount =
    songSlides?.length ??
    (liveItem?.kind === "presentation" ? visibleSlides(liveItem.slides).length : liveItem ? 1 : 0)
  const totalBuilds = totalClickSteps(programSlide)

  const outputOpen = useOutputStore((s) => s.outputOpen)
  const reachesRoom = useReachesRoom()
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const screenSize = isNonWide(monitorSize) ? monitorSize : undefined
  // After this window reloads, Program starts empty while the room screen may
  // still show what was sent before. Remove takes that off too.
  const retained = useOutputStore(roomKeptFrame) && !seen
  const roomEmpty = !useOutputStore(roomShowsRetained)
  const held = useHeldNote()
  const coverNote = useCoverNote()

  // A deck counts its slides, and a song names its part as Slides does. A single
  // verse names what is on screen instead, as the reference bar over the monitor used to.
  const builds = totalBuilds > 0 ? `Build ${programBuildStep} of ${totalBuilds}` : null
  const pointLabel = onAir && !inGap ? summaryLabel(programSlide?.id) : null
  const songPlace =
    liveItem && songSlides?.[liveSlideIndex] && !inGap
      ? placeOf(liveItem, songSlides, liveSlideIndex, null, undefined)
      : null
  const stale = useSummaryDeck((s) => s.stale)
  const staleText = stale && onAir ? staleNote(stale) : null
  // A strip has no room for the empty state that says this, so the row does.
  const roomNote =
    staleText ??
    (retained ? "Still on the room screen" : held && !logo ? `${held.title}. ${held.back}` : null)
  // With nothing on screen there is no place to name, even though the live
  // item stays for the Slides piece to step.
  const placeLabel = coverNote
    ? coverNote
    : onAir
      ? (itemOnAir && (liveSlideCount > 1 || inGap)
          ? [
              pointLabel ??
                songPlace ??
                `Slide ${inGap ? "–" : liveSlideIndex + 1} of ${liveSlideCount}`,
              builds,
            ]
          : [program?.reference, builds]
        )
          .filter(Boolean)
          .join(" · ")
      : ""

  return (
    <div data-slot="program-panel" className={MONITOR_SHELL}>
      {/* Remove is under the monitor. More turns the main screen on and
          off. The Slides piece steps the screen. */}
      <PanelHeader
        title="On screen"
        className={MONITOR_HEADER}
        icon={
          // Where the monitor gives way, this dot keeps its ring's meaning:
          // amber also for a frame the room kept from before a reload.
          (seen || retained) && (
            <span
              aria-hidden
              data-slot="program-dot"
              className={cn(
                "hidden size-2.5 shrink-0 rounded-full piece-mini:block piece-tiny:block [@container_piece_(max-height:176px)_and_(max-width:160px)]:block",
                seen && reachesRoom ? "bg-live" : "bg-warning",
              )}
            />
          )
        }
        menu={
          <DropdownMenuItem onSelect={() => switchMain(!outputOpen)}>
            {outputOpen ? <MonitorOffIcon /> : <MonitorIcon />}
            {outputOpen ? "Turn off main screen…" : "Turn on main screen"}
          </DropdownMenuItem>
        }
      />
      <div data-slot="program-content" className={MONITOR_CONTENT}>
        {/* The stage stays mounted when the screen goes black, so the fade to
            black plays here as in the room and the next take fades in. */}
        <Monitor
          live={seen && reachesRoom}
          warn={(seen && !reachesRoom) || retained}
          // On the dark fill, since a white slide can be behind it.
          tag={
            seen &&
            (reachesRoom ? (
              <OnAirTag only={logo ? "logo" : picture.cleared ? "words cleared" : null} />
            ) : (
              <RoomOffTag className="bg-control" />
            ))
          }
        >
          <StagePreview
            className={screenSize ? "ring-1 ring-white/25" : STAGE_FIT}
            screenSize={screenSize}
            {...picture}
            // The engine plays the clip on screen. The logo's plays in its own picture.
            program={!logo}
            transition={programTransition}
            backgroundKey={programBackgroundKey}
            foregroundKey={programForegroundKey}
          />
          {!seen && (
            // Comes in once the fade to black is over.
            <div
              className="absolute inset-0 flex animate-in bg-[#050508] fill-mode-both fade-in"
              style={{ animationDelay: `${transitionDurationSeconds(programTransition)}s` }}
            >
              {retained ? (
                <EmptyState
                  object="screen"
                  title="Still on the room screen"
                  detail="Hark reloaded, and the room screen kept what was showing before. Press Remove to take it off, or take something from Preview."
                  compact
                  className="piece-strip:hidden"
                />
              ) : held ? (
                <EmptyState
                  object="screen"
                  title={held.title}
                  detail={`${held.back} Or take something from Preview to show it.`}
                  compact
                  className="piece-strip:hidden"
                />
              ) : (
                <EmptyState
                  object="screen"
                  title="Nothing on screen"
                  detail="No verse, song, slide or media is showing. Take something from Preview to show it."
                  compact
                  className="piece-strip:hidden"
                />
              )}
            </div>
          )}
        </Monitor>
        <div
          data-slot="program-controls"
          className={cn(
            MONITOR_CONTROLS,
            // A band tall enough puts the name over Remove, so it can be read.
            "[@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:h-auto [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:flex-col [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:items-start [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:justify-center [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:gap-1",
          )}
        >
          <span
            data-slot="program-place"
            title={roomNote ?? (placeLabel || undefined)}
            className={cn(
              "min-w-0 flex-1 text-sm leading-[1.3] font-semibold tabular-nums piece-mini:hidden piece-tiny:hidden [@container_piece_(max-height:176px)_and_(max-width:160px)]:hidden",
              // The operator reads why the room still has old words without hovering.
              staleText
                ? "line-clamp-2 text-warning"
                : roomNote
                  ? cn("hidden piece-strip:line-clamp-2", retained ? "text-warning" : "text-text-2")
                  : "truncate text-text-2 [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:line-clamp-2 [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:whitespace-normal",
              "empty:hidden [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:w-full [@container_piece_(140px<=height<=176px)_and_(min-width:161px)]:flex-none",
            )}
          >
            {roomNote ?? placeLabel}
          </span>
          {/* Remove takes the room screen to black without closing it,
              including a frame the room kept across a reload. In a narrow
              piece it becomes a circle and keeps its name. */}
          <Button
            variant="secondary"
            className={`${CIRCLE_DARK} @max-[304px]/controls:size-10 @max-[304px]/controls:px-0! @max-[80px]/controls:size-9!`}
            disabled={!seen && roomEmpty}
            title="Remove from the screen"
            onClick={() => useBroadcastStore.getState().clearProgram()}
          >
            <XIcon />
            <span className="@max-[304px]/controls:sr-only">Remove</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
