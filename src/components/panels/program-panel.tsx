import { outputs } from "@/engine"
import { PanelHeader } from "@/components/ui/panel-header"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { FIT_STAGE, StagePreview } from "@/components/ui/stage-preview"
import { useBroadcastStore, useScheduleStore, scheduleActions, gapStepsInItem } from "@/stores"
import { isOnAir, pickThemeForKind } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { totalClickSteps } from "@/lib/element-builds"
import { visibleSlides } from "@/lib/presentation-migrate"
import {
  MonitorIcon,
  MonitorOffIcon,
  SquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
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
      ? liveItem.sections.length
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

  return (
    <div
      data-slot="program-panel"
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-card-edge bg-card"
    >
      <PanelHeader title="On screen">
        <div className="flex items-center gap-2">
          {canStep && (
            <div className="flex items-center gap-0.5">
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(-1)}
                disabled={!canBack}
                title="Previous slide (PageUp)"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="px-0.5 text-[0.625rem] text-muted-foreground tabular-nums">
                {inGap ? "–" : liveSlideIndex + 1}/{liveSlideCount}
                {totalBuilds > 0 ? ` · ${programBuildStep}/${totalBuilds}` : ""}
              </span>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(1)}
                disabled={!canNext}
                title="Next slide (PageDown)"
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            disabled={!onAir}
            onClick={() => useBroadcastStore.getState().clearProgram()}
          >
            <SquareIcon className="size-3" />
            Black
          </Button>
          <Button
            variant={outputOpen ? "secondary" : "outline"}
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={() => void outputs.toggle("live")}
          >
            {outputOpen ? (
              <MonitorOffIcon className="size-3.5" />
            ) : (
              <MonitorIcon className="size-3.5" />
            )}
            {outputOpen ? "Hide output" : "Show output"}
          </Button>
        </div>
      </PanelHeader>

      {program && (
        <div className="shrink-0 truncate border-b border-border px-3 py-1 text-[0.625rem] text-muted-foreground">
          {program.reference}
        </div>
      )}
      {/* A size container, so the 16:9 stage fits the piece however a desk shapes it. */}
      <div className="[container-type:size] flex min-h-0 flex-1 items-center justify-center p-3">
        {onAir ? (
          <StagePreview
            className={FIT_STAGE}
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
        ) : (
          <EmptyState
            icon={MonitorIcon}
            title="Nothing on screen"
            detail="No verse, song, slide or media is showing. Take something from Preview to show it."
          />
        )}
      </div>
    </div>
  )
}
