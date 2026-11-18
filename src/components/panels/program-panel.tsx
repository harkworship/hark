import { outputs } from "@/engine"
import { PanelHeader } from "@/components/ui/panel-header"
import { Button } from "@/components/ui/button"
import { StagePreview } from "@/components/ui/stage-preview"
import { useBroadcastStore, useScheduleStore, scheduleActions } from "@/stores"
import { isOnAir, pickThemeForKind } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { totalClickSteps } from "@/lib/element-builds"
import { cn } from "@/lib/utils"
import {
  MonitorIcon,
  MonitorOffIcon,
  SquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react"

/** In a narrow header a labelled button becomes a 24px circle like the arrows. */
const COMPACT_BUTTON = "@max-md/panel-header:size-6 @max-md/panel-header:px-0!"
/** The label leaves the layout in a narrow header but still names the button. */
const COMPACT_LABEL = "@max-md/panel-header:sr-only"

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
  const liveSlideCount =
    liveItem?.kind === "song"
      ? liveItem.sections.length
      : liveItem?.kind === "presentation"
        ? liveItem.slides.length
        : liveItem
          ? 1
          : 0
  // ◀ ▶ also step click builds, so they stay enabled on a slide with builds.
  const totalBuilds = totalClickSteps(programSlide)
  const buildsAhead = programBuildStep < totalBuilds
  const canStep = liveSlideCount > 1 || totalBuilds > 0

  const outputOpen = useOutputStore((s) => s.outputOpen)

  return (
    <div
      data-slot="program-panel"
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-card-edge bg-card"
    >
      {/* At the 1024px minimum window Program can be about 160px wide. Below
          the header's md width the buttons drop their visible labels (the
          text stays for screen readers) and the build count, and the group
          wraps under the title if it still does not fit. */}
      <PanelHeader title="Program" className="flex-wrap py-1.5">
        <div className="flex items-center gap-2 @max-md/panel-header:gap-1">
          {canStep && (
            <div className="flex items-center gap-0.5">
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(-1)}
                disabled={liveSlideIndex <= 0 && programBuildStep <= 0}
                title="Previous slide (PageUp)"
                aria-label="Previous slide"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="px-0.5 text-[0.625rem] text-muted-foreground tabular-nums">
                {liveSlideIndex + 1}/{liveSlideCount}
                {totalBuilds > 0 && (
                  <span className="@max-md/panel-header:hidden">
                    {` · ${programBuildStep}/${totalBuilds}`}
                  </span>
                )}
              </span>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(1)}
                disabled={liveSlideIndex >= liveSlideCount - 1 && !buildsAhead}
                title="Next slide (PageDown)"
                aria-label="Next slide"
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            className={cn("h-7 gap-1.5 text-xs", COMPACT_BUTTON)}
            disabled={!onAir}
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
            onClick={() => void outputs.toggle("live")}
          >
            {outputOpen ? (
              <MonitorOffIcon className="size-3.5" />
            ) : (
              <MonitorIcon className="size-3.5" />
            )}
            <span className={COMPACT_LABEL}>{outputOpen ? "Hide output" : "Show output"}</span>
          </Button>
        </div>
      </PanelHeader>

      {program && (
        <div className="shrink-0 truncate border-b border-border px-3 py-1 text-[0.625rem] text-muted-foreground">
          {program.reference}
        </div>
      )}
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        <StagePreview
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
      </div>
    </div>
  )
}
