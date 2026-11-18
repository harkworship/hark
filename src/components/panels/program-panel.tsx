import { useEffect, useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { PanelHeader } from "@/components/ui/panel-header"
import { Button } from "@/components/ui/button"
import { StagePreview } from "@/components/ui/stage-preview"
import { useBroadcastStore, useScheduleStore, scheduleActions } from "@/stores"
import { pickThemeForKind } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { totalClickSteps } from "@/lib/element-builds"
import {
  MonitorIcon,
  MonitorOffIcon,
  SquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react"

/**
 * Program — what is actually on the live output window. Only `take()` /
 * `clearProgram()` change it. "Open output" reveals the fullscreen window;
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
  const onAir =
    program !== null || programMedia !== null || programSlide !== null || programCountdown !== null

  // Live cursor — enables ◀ ▶ to step a multi-slide item (e.g. a song) on screen.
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
  // Click-to-build: ◀ ▶ also step builds, so they stay live on a built slide.
  const totalBuilds = totalClickSteps(programSlide)
  const buildsAhead = programBuildStep < totalBuilds
  const canStep = liveSlideCount > 1 || totalBuilds > 0

  const outputOpen = useOutputStore((s) => s.outputOpen)
  const setOutputOpen = useOutputStore((s) => s.setOutputOpen)

  useEffect(() => {
    void invoke<boolean>("live_output_is_open")
      .then(setOutputOpen)
      .catch(() => {})
  }, [setOutputOpen])

  const toggleOutput = useCallback(async () => {
    try {
      if (outputOpen) {
        await invoke("hide_live_output")
        setOutputOpen(false)
      } else {
        await invoke("show_live_output", {
          monitorIndex: useOutputStore.getState().monitorIndex,
        })
        // The output pulls current state on load, but push once more so it's
        // guaranteed in sync the instant it appears.
        useBroadcastStore.getState().syncProgramToOutput()
        setOutputOpen(true)
      }
    } catch {
      // command unavailable
    }
  }, [outputOpen, setOutputOpen])

  return (
    <div
      data-slot="program-panel"
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card"
    >
      <PanelHeader title="Program">
        <div className="flex items-center gap-2">
          {canStep && (
            <div className="flex items-center gap-0.5">
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(-1)}
                disabled={liveSlideIndex <= 0 && programBuildStep <= 0}
                title="Previous slide (PageUp)"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="px-0.5 text-[0.625rem] tabular-nums text-muted-foreground">
                {liveSlideIndex + 1}/{liveSlideCount}
                {totalBuilds > 0 ? ` · ${programBuildStep}/${totalBuilds}` : ""}
              </span>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={() => scheduleActions.liveAdvance(1)}
                disabled={liveSlideIndex >= liveSlideCount - 1 && !buildsAhead}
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
            onClick={toggleOutput}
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
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        <StagePreview
          theme={activeTheme}
          verse={program}
          media={programMedia}
          slide={programSlide}
          countdown={programCountdown}
          reportProgress
          transition={programTransition}
          backgroundKey={programBackgroundKey}
          foregroundKey={programForegroundKey}
          buildStep={programBuildStep}
        />
      </div>
    </div>
  )
}
