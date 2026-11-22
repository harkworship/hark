import { outputs } from "@/engine"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import {
  CIRCLE_DARK,
  Monitor,
  MONITOR_CONTENT,
  MONITOR_CONTROLS,
  OnAirTag,
} from "@/components/ui/monitor"
import { useBroadcastStore, useScheduleStore, scheduleActions, gapStepsInItem } from "@/stores"
import { isOnAir, pickThemeForKind } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { totalClickSteps } from "@/lib/element-builds"
import { visibleSlides } from "@/lib/presentation-migrate"
import { slidesForItem } from "@/lib/schedule-slides"
import { transitionDurationSeconds } from "@/lib/transition"
import { MonitorIcon, MonitorOffIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react"

/**
 * Program shows what is on the live output window. Only `take()` and
 * `clearProgram()` change it. "Open output" shows the fullscreen window and
 * "Black" blanks the screen without closing it.
 */
export function ProgramPanel() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const programKind = useBroadcastStore((s) => s.programKind)
  const program = useBroadcastStore((s) => s.program)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  const programBackgroundKey = useBroadcastStore((s) => s.programBackgroundKey)
  const programForegroundKey = useBroadcastStore((s) => s.programForegroundKey)
  const programTransition = useBroadcastStore((s) => s.programTransition)
  const programBuildStep = useBroadcastStore((s) => s.programBuildStep)

  const activeTheme = pickThemeForKind(themes, scriptureThemeId, songThemeId, programKind)
  const onAir = isOnAir({ program, programMedia, programSlide, programCountdown })

  // Lets ◀ ▶ step through a multi-slide item such as a song.
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  // A live slide the deck no longer shows leaves a gap. The counter then names
  // no place, since the cursor is not on air, and ◀ ▶ go where PageUp and
  // PageDown go from the gap.
  const inGap = useScheduleStore((s) => s.liveGap !== null)
  const gapBack = useScheduleStore((s) => gapStepsInItem(s, -1))
  const gapNext = useScheduleStore((s) => gapStepsInItem(s, 1))
  const liveSlideCount =
    liveItem?.kind === "song"
      ? slidesForItem(
          liveItem,
          undefined,
          themes.find((t) => t.id === songThemeId),
        ).length
      : liveItem?.kind === "presentation"
        ? visibleSlides(liveItem.slides).length
        : liveItem
          ? 1
          : 0
  // ◀ ▶ also step click builds, so they stay enabled on a slide with builds.
  const totalBuilds = totalClickSteps(programSlide)
  const buildsAhead = programBuildStep < totalBuilds
  // The on-air slide of a gap is not counted, so a gap keeps ◀ ▶ on.
  const canStep = liveSlideCount > 1 || totalBuilds > 0 || inGap
  const canBack = (inGap ? gapBack : liveSlideIndex > 0) || programBuildStep > 0
  const canNext = (inGap ? gapNext : liveSlideIndex < liveSlideCount - 1) || buildsAhead

  const outputOpen = useOutputStore((s) => s.outputOpen)
  // After this window reloads, Program starts empty while the room screen may
  // still show what was sent before. Clear slide clears that too.
  const retained = useOutputStore(roomShowsRetained) && !onAir

  // A multi-slide item counts its slides. A single verse names what is on
  // screen instead, as the reference bar over the monitor used to.
  const builds = totalBuilds > 0 ? `Build ${programBuildStep} of ${totalBuilds}` : null
  const placeLabel = (
    liveSlideCount > 1 || inGap
      ? [`Slide ${inGap ? "–" : liveSlideIndex + 1} of ${liveSlideCount}`, builds]
      : [onAir ? program?.reference : null, builds]
  )
    .filter(Boolean)
    .join(" · ")

  return (
    <div data-slot="program-panel" className={PIECE_SHELL}>
      {/* Clear slide and the arrows are under the monitor. More keeps the
          room window's Show output. */}
      <PanelHeader
        title="On screen"
        menu={
          <DropdownMenuItem onSelect={() => void outputs.toggle("live")}>
            {outputOpen ? <MonitorOffIcon /> : <MonitorIcon />}
            {outputOpen ? "Hide output" : "Show output"}
          </DropdownMenuItem>
        }
      />
      <div data-slot="program-content" className={MONITOR_CONTENT}>
        {/* The stage stays mounted when the screen goes black, so the fade to
            black plays here as in the room and the next take fades in. */}
        <Monitor live={onAir} tag={onAir && <OnAirTag />}>
          <StagePreview
            className={STAGE_FIT}
            theme={activeTheme}
            verse={program}
            media={programMedia}
            slide={programSlide}
            countdown={programCountdown}
            program
            transition={programTransition}
            backgroundKey={programBackgroundKey}
            foregroundKey={programForegroundKey}
            buildStep={programBuildStep}
          />
          {!onAir && (
            // Comes in once the fade to black is over.
            <div
              className="absolute inset-0 flex animate-in bg-[#050508] fill-mode-both fade-in"
              style={{ animationDelay: `${transitionDurationSeconds(programTransition)}s` }}
            >
              {retained ? (
                <EmptyState
                  icon={MonitorIcon}
                  title="Still on the room screen"
                  detail="Hark reloaded, and the room screen kept what was showing before. Press Clear slide to clear it, or take something from Preview."
                  compact
                />
              ) : (
                <EmptyState
                  icon={MonitorIcon}
                  title="Nothing on screen"
                  detail="No verse, song, slide or media is showing. Take something from Preview to show it."
                  compact
                />
              )}
            </div>
          )}
        </Monitor>
        <div data-slot="program-controls" className={MONITOR_CONTROLS}>
          <span
            data-slot="program-place"
            title={placeLabel || undefined}
            className="min-w-0 flex-1 truncate text-sm leading-[1.3] font-semibold text-text-2 tabular-nums"
          >
            {placeLabel}
          </span>
          {/* ◀ ▶ step a multi-slide item or a slide's click builds, as
              PageUp and PageDown do. They stay in place, off, for a single
              verse. */}
          <Button
            variant="secondary"
            size="icon"
            className={CIRCLE_DARK}
            onClick={() => scheduleActions.liveAdvance(-1)}
            disabled={!canStep || !canBack}
            title="Previous slide (PageUp)"
            aria-label="Previous slide"
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            className={CIRCLE_DARK}
            onClick={() => scheduleActions.liveAdvance(1)}
            disabled={!canStep || !canNext}
            title="Next slide (PageDown)"
            aria-label="Next slide"
          >
            <ChevronRightIcon />
          </Button>
          {/* Clear slide takes the room screen to black without closing it,
              including a frame the room kept across a reload. In a narrow
              piece it becomes a circle and keeps its name. */}
          <Button
            variant="secondary"
            className={`${CIRCLE_DARK} @max-[19rem]/controls:size-10 @max-[19rem]/controls:px-0!`}
            disabled={!onAir && !retained}
            title="Clear slide"
            onClick={() => useBroadcastStore.getState().clearProgram()}
          >
            <XIcon />
            <span className="@max-[19rem]/controls:sr-only">Clear slide</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
