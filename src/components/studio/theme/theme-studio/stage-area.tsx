/** The stage with its toolbar, zoom and screen shape. */
import { Button } from "@/components/ui/button"
import { playTransition } from "../actions"
import { PlayIcon, MinusIcon, PlusIcon, ScanIcon } from "lucide-react"
import { useThemeUi, themeUi } from "../studio-ui"
import { stepZoom } from "../../slides/studio-ui"
import { useOutputStore } from "@/stores/output-store"
import { isNonWide, stageResolution, screenShape, SCREEN_SHAPES } from "@/lib/screen-geometry"
import { StudioMenu, Tip } from "../../shell"
import type { ThemeMode } from "../studio-ui"
import { HymnPicker } from "../hymn-picker"
import { ThemeToolbar } from "../toolbars"
import { ThemeStage } from "../stage"
import { cn } from "@/lib/utils"
import { ScopeLine, StageHints, ReadabilityLine, SampleChips } from "./hints"
import { PageStrip } from "./page-strip"

/** Runs the theme's transition on the stage from black, as the output would air it. */
function PlayButton() {
  return (
    <Button variant="outline" size="sm" className="shrink-0" onClick={playTransition}>
      <PlayIcon />
      <span className="@max-[640px]/stage:sr-only">Play transition</span>
    </Button>
  )
}

function ZoomControls() {
  const zoom = useThemeUi((s) => s.zoom)
  const fit = useThemeUi((s) => s.fitScale)
  const k = zoom ?? fit
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Zoom">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        onClick={() => themeUi.set({ zoom: stepZoom(k, -1) })}
      >
        <MinusIcon />
      </Button>
      <span className="w-12 text-center text-compact text-text-2 tabular-nums">
        {Math.round(k * 100)}%
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        onClick={() => themeUi.set({ zoom: stepZoom(k, 1) })}
      >
        <PlusIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="aria-pressed:bg-chalk aria-pressed:text-ink"
        aria-pressed={zoom === null}
        onClick={() => themeUi.set({ zoom: null })}
      >
        Fit
      </Button>
    </div>
  )
}

function ScreenShapeButton() {
  const override = useThemeUi((s) => s.previewShape)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const effective = override ?? (isNonWide(monitorSize) ? stageResolution(monitorSize) : null)
  const activeLabel = effective ? screenShape(effective) : "16:9"
  const spec = () => [
    ...(isNonWide(monitorSize) && monitorSize
      ? [
          {
            label: `Main screen · ${screenShape(monitorSize)}`,
            checked: override === null,
            onSelect: () => themeUi.set({ previewShape: null }),
          },
          "separator" as const,
        ]
      : []),
    ...SCREEN_SHAPES.map((s) => ({
      label: s.label,
      hint: s.hint,
      checked:
        override !== null
          ? override.width === s.size.width && override.height === s.size.height
          : !isNonWide(monitorSize) && s.label === "16:9",
      onSelect: () => themeUi.set({ previewShape: s.size }),
    })),
  ]
  return (
    <StudioMenu
      align="end"
      spec={spec}
      onOpenChange={(menuOpen) => themeUi.set({ menuOpen })}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 tabular-nums"
          aria-label={`Preview screen shape: ${activeLabel}`}
        >
          {activeLabel}
        </Button>
      }
    />
  )
}

export function Stage({ kind }: { kind: ThemeMode }) {
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const override = useThemeUi((s) => s.previewShape)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const effective = override ?? (isNonWide(monitorSize) ? stageResolution(monitorSize) : null)
  const shapeLabel = effective ? screenShape(effective) : "16:9"
  const song = kind === "song"
  return (
    <main
      aria-label="Theme"
      className="@container/stage flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      {song ? (
        // The Song designer puts its toolbar over the slide, beside the fit chip.
        <div className="flex h-16 shrink-0 items-center justify-between gap-3 px-4">
          <ScopeLine />
          <HymnPicker />
        </div>
      ) : (
        // Under 1200px the toolbar narrows, the screen name goes and the edge
        // guide keeps its box and an icon, with its name in a tooltip.
        <div
          data-testid="stage-top-row"
          className="flex h-[72px] shrink-0 items-center justify-between gap-3 px-4 @min-[1200px]/stage:grid @min-[1200px]/stage:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
        >
          <span className="hidden truncate pl-2 text-compact text-text-2 @min-[1200px]/stage:block">
            Main screen · {shapeLabel}
          </span>
          <ThemeToolbar />
          <Tip label="Screen edge guide" side="bottom">
            <label className="flex min-h-9 shrink-0 items-center justify-end gap-2 text-compact text-text-2">
              <input
                type="checkbox"
                checked={edgeGuide}
                onChange={(e) => themeUi.set({ edgeGuide: e.target.checked })}
                className="size-4 accent-[var(--color-action)] outline-none focus-visible:shadow-focus"
              />
              <ScanIcon className="size-4 @min-[1200px]/stage:hidden" aria-hidden />
              <span className="@max-[1200px]/stage:sr-only">Screen edge guide</span>
            </label>
          </Tip>
        </div>
      )}
      <ThemeStage toolbar={song ? <ThemeToolbar /> : undefined} />
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-4 px-6 py-1">
        <StageHints />
        <div className="flex shrink-0 items-center gap-3">
          <ScreenShapeButton />
          <ReadabilityLine />
        </div>
      </div>
      <div
        data-testid="stage-bottom-bar"
        className={cn(
          "flex shrink-0 items-center gap-3 border-t border-hairline px-6 @max-[640px]/stage:px-3",
          song ? "py-2" : "h-14",
        )}
      >
        {song ? <PageStrip /> : <SampleChips />}
        {!song && <PlayButton />}
        <ZoomControls />
      </div>
    </main>
  )
}
