import { outputs } from "@/engine"
import { PanelHeader, PieceMenu, PIECE_CARD } from "@/components/ui/panel-header"
import { MONITOR } from "@/components/panels/preview-panel"
import { Badge } from "@/components/ui/badge"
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
  XIcon,
} from "lucide-react"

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

  const slideCount = `${inGap ? "–" : liveSlideIndex + 1} of ${liveSlideCount}`
  const canClear = onAir || retained

  return (
    <div data-slot="program-panel" className={PIECE_CARD}>
      <PanelHeader title="On screen">
        <PieceMenu label="On screen options">
          <DropdownMenuItem
            disabled={!canClear}
            onSelect={() => useBroadcastStore.getState().clearProgram()}
          >
            <SquareIcon />
            Black
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void outputs.toggle("live")}>
            {outputOpen ? <MonitorOffIcon /> : <MonitorIcon />}
            {outputOpen ? "Hide output" : "Show output"}
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>

      {/* The stage stays mounted when the screen goes black, so the fade to
          black plays here as in the room and the next take fades in. */}
      <div data-slot="program-monitor" className={cn(STAGE_BODY, "relative pt-0 pb-3")}>
        <div
          className={cn(MONITOR, "aspect-video", STAGE_FIT, onAir && "border-[3px] border-live")}
        >
          <StagePreview
            className="size-full rounded-none"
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
          {onAir && (
            <Badge variant="live" className="absolute top-3 left-3">
              On air
            </Badge>
          )}
        </div>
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
                detail="Hark reloaded, and the room screen kept what was showing before. Press Clear slide to clear it, or take something from Preview."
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
      <div
        data-slot="program-footer"
        className="@container/program-footer flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-2 px-4 pb-4 @max-[18rem]/program-footer:px-3 @max-[18rem]/program-footer:pb-3"
      >
        {/* The caption keeps the old reference line. It gives way before the buttons do. */}
        <span
          data-slot="program-caption"
          className="min-w-0 flex-1 basis-24 truncate text-sm text-text-2 tabular-nums @max-[18rem]/program-footer:hidden"
          title={program?.reference}
        >
          {liveSlideCount > 0 && onAir ? (
            <>
              Slide {slideCount}
              {totalBuilds > 0 && ` · build ${programBuildStep} of ${totalBuilds}`}
              {program && ` · ${program.reference}`}
            </>
          ) : (
            program?.reference
          )}
        </span>
        {canStep && (
          <div data-slot="program-step" className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="icon"
              onClick={() => scheduleActions.liveAdvance(-1)}
              disabled={!canBack}
              title="Previous slide (PageUp)"
              aria-label="Previous slide"
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              variant="secondary"
              size="icon"
              onClick={() => scheduleActions.liveAdvance(1)}
              disabled={!canNext}
              title="Next slide (PageDown)"
              aria-label="Next slide"
            >
              <ChevronRightIcon />
            </Button>
          </div>
        )}
        <Button
          variant="secondary"
          disabled={!canClear}
          title="Clear slide"
          className={cn("@max-[22rem]/program-footer:size-10 @max-[22rem]/program-footer:px-0!")}
          onClick={() => useBroadcastStore.getState().clearProgram()}
        >
          <XIcon />
          <span className="@max-[22rem]/program-footer:sr-only">Clear slide</span>
        </Button>
      </div>
    </div>
  )
}
