import { outputs } from "@/engine"
import { PanelHeader, PieceMore } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { StagePreview, STAGE_BODY, STAGE_FIT } from "@/components/ui/stage-preview"
import { useBroadcastStore, useScheduleStore, scheduleActions, gapStepsInItem } from "@/stores"
import { isOnAir, pickThemeForKind } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { totalClickSteps } from "@/lib/element-builds"
import { visibleSlides } from "@/lib/presentation-migrate"
import { slidesForItem } from "@/lib/schedule-slides"
import { transitionDurationSeconds } from "@/lib/transition"
import { cn } from "@/lib/utils"
import {
  MonitorIcon,
  MonitorOffIcon,
  SquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react"

// Measured in Chrome: the title, gap and full controls with a 200/300 counter
// need 376px inside the header's padding, and the container query measures
// that inner width. Below 25rem (400px) they go compact. Panel headers are
// 160px wide at a 1024px window, 288 at 1280, 368 at 1440 and 448 at 1600, so
// only the 1600px window gets the full controls.
/** In a narrow header a labelled button becomes a 24px circle like the arrows. */
const COMPACT_BUTTON = "@max-[25rem]/panel-header:size-6 @max-[25rem]/panel-header:px-0!"
/** The label leaves the layout in a narrow header but still names the button. */
const COMPACT_LABEL = "@max-[25rem]/panel-header:sr-only"
// The compact title and controls with a 200/300 counter need 217px on one
// row. Below 14rem (224px) the step group takes its own row under the title
// and output buttons, so the header stays two rows and never three. The
// header's wrapper and the controls row then dissolve (`contents`), so the
// groups wrap as header items. The output buttons come first in the DOM at
// every width, so Tab follows the order on screen.
/** Below 14rem the controls row dissolves into the header's own rows. */
const TWO_ROW_CONTROLS = "@max-[14rem]/panel-header:contents"
/** Below 14rem the step group fills the second row, aligned right. */
const TWO_ROW_STEP = "@max-[14rem]/panel-header:basis-full @max-[14rem]/panel-header:justify-end"
/** Below 14rem the output buttons sit at the right of the title row. */
const TWO_ROW_OUTPUT = "@max-[14rem]/panel-header:ml-auto"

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
  // The on-air slide of a gap is not counted, so a gap keeps ◀ ▶ shown.
  const canStep = liveSlideCount > 1 || totalBuilds > 0 || inGap
  const canBack = (inGap ? gapBack : liveSlideIndex > 0) || programBuildStep > 0
  const canNext = (inGap ? gapNext : liveSlideIndex < liveSlideCount - 1) || buildsAhead

  const outputOpen = useOutputStore((s) => s.outputOpen)
  // After this window reloads, Program starts empty while the room screen may
  // still show what was sent before. Black clears that too.
  const retained = useOutputStore(roomShowsRetained) && !onAir

  return (
    <div data-slot="program-panel" className={PIECE_SHELL}>
      {/* At the 1024px minimum window Program can be 160px wide. Below 25rem
          the buttons drop their visible labels (the text stays for screen
          readers) and the build count. Below 14rem the output buttons share
          the title row and the step group takes the second row. */}
      <PanelHeader title="On screen" className="flex-wrap gap-y-1 [&>div]:contents">
        <div
          data-slot="program-controls"
          className={cn(
            "flex flex-wrap items-center justify-end gap-x-2 gap-y-1 @max-[25rem]/panel-header:gap-x-1",
            TWO_ROW_CONTROLS,
          )}
        >
          <div
            data-slot="program-output"
            className={cn(
              "flex items-center gap-2 @max-[25rem]/panel-header:gap-1",
              TWO_ROW_OUTPUT,
            )}
          >
            <Button
              variant="outline"
              size="sm"
              className={cn("h-7 gap-1.5 text-xs", COMPACT_BUTTON)}
              disabled={!onAir && !retained}
              title="Black"
              onClick={() => useBroadcastStore.getState().clearProgram()}
            >
              <SquareIcon className="size-3" />
              <span className={COMPACT_LABEL}>Black</span>
            </Button>
            <Button
              variant={outputOpen ? "secondary" : "outline"}
              size="sm"
              className={cn("h-7 gap-1.5 text-xs", COMPACT_BUTTON)}
              title={outputOpen ? "Hide output" : "Show output"}
              data-room-show
              onClick={() => void outputs.toggle("live")}
            >
              {outputOpen ? (
                <MonitorOffIcon className="size-3.5" />
              ) : (
                <MonitorIcon className="size-3.5" />
              )}
              <span className={COMPACT_LABEL}>{outputOpen ? "Hide output" : "Show output"}</span>
            </Button>
            {/* More sits with the output buttons, so it stays on the title row
                when the step group wraps under it. */}
            <PieceMore title="On screen">
              <DropdownMenuItem
                disabled={!onAir && !retained}
                onSelect={() => useBroadcastStore.getState().clearProgram()}
              >
                <SquareIcon />
                Black
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void outputs.toggle("live")}>
                {outputOpen ? <MonitorOffIcon /> : <MonitorIcon />}
                {outputOpen ? "Hide output" : "Show output"}
              </DropdownMenuItem>
            </PieceMore>
          </div>
          {canStep && (
            <div data-slot="program-step" className={cn("flex items-center gap-0.5", TWO_ROW_STEP)}>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(-1)}
                disabled={!canBack}
                title="Previous slide (PageUp)"
                aria-label="Previous slide"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="px-0.5 text-2xs text-text-3 tabular-nums">
                {inGap ? "–" : liveSlideIndex + 1}/{liveSlideCount}
                {totalBuilds > 0 && (
                  <span className="@max-[25rem]/panel-header:hidden">
                    {` · ${programBuildStep}/${totalBuilds}`}
                  </span>
                )}
              </span>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(1)}
                disabled={!canNext}
                title="Next slide (PageDown)"
                aria-label="Next slide"
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      </PanelHeader>

      {program && (
        <div className="shrink-0 truncate border-b border-hairline px-3 py-1 text-2xs text-text-3">
          {program.reference}
        </div>
      )}
      {/* The stage stays mounted when the screen goes black, so the fade to
          black plays here as in the room and the next take fades in. */}
      <div className={cn(STAGE_BODY, "relative")}>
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
            className="absolute inset-0 flex animate-in bg-surface fill-mode-both fade-in"
            style={{ animationDelay: `${transitionDurationSeconds(programTransition)}s` }}
          >
            {retained ? (
              <EmptyState
                icon={MonitorIcon}
                title="Still on the room screen"
                detail="Hark reloaded, and the room screen kept what was showing before. Press Black to clear it, or take something from Preview."
              />
            ) : (
              <EmptyState
                icon={MonitorIcon}
                title="Nothing on screen"
                detail="No verse, song, slide or media is showing. Take something from Preview to show it."
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
