/** The middle of the slide designer. The Studios for the Presentation and Sermon summary themes use it too. */
import { ScanIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { usePresentationStore } from "@/stores/presentation-store"
import { SummaryBar } from "../pres-theme/summary-bar"
import { Tip } from "../shell"
import { refocusIfLost } from "./actions"
import { SlidesCanvas } from "./canvas"
import { useThemeMode } from "./hooks"
import { PageStrip } from "./page-strip"
import { StageHints } from "./stage-hints"
import { studioUi, useStudioUi } from "./studio-ui"
import { keepTemplate, leaveTemplate } from "./template-preview"
import { ContextToolbar } from "./toolbars"

/** The bar that replaces the toolbar while a template is on trial. */
function TemplateBar() {
  const preview = useStudioUi((s) => s.templatePreview)
  const slideNo = usePresentationStore(
    (s) => (s.draft?.slides.findIndex((x) => x.id === preview?.slideId) ?? -1) + 1,
  )
  if (!preview) return null
  return (
    <div
      role="toolbar"
      aria-label="Template preview"
      className="pointer-events-auto flex h-14 items-center gap-2 rounded-full bg-control py-1.5 pr-1.5 pl-5 shadow-lifted"
    >
      <span className="text-[14px] text-text">
        Previewing · <span className="font-semibold">{preview.name}</span>
      </span>
      <Button
        className="ml-3"
        onClick={() => {
          keepTemplate()
          refocusIfLost()
        }}
      >
        Use on slide {slideNo}
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          leaveTemplate()
          refocusIfLost()
        }}
      >
        Go back
      </Button>
    </div>
  )
}

/** The slide, its toolbar and hints. The theme Studio has no page strip: its slide is the master. */
export function Stage() {
  const themeMode = useThemeMode()
  const edgeGuide = useStudioUi((s) => s.edgeGuide)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const count = usePresentationStore((s) => s.draft?.slides.length ?? 0)
  const index = usePresentationStore(
    (s) => s.draft?.slides.findIndex((x) => x.id === s.activeSlideId) ?? -1,
  )
  const previewing = useStudioUi((s) => !!s.templatePreview)
  const summaryTheme = usePresentationStore((s) => s.themeDraftKind === "summary" && themeMode)
  return (
    <main
      aria-label={themeMode ? "Theme master" : "Slide"}
      className="@container/stage flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      {/* The label column never shrinks below its text, so the toolbar gives way
          instead. On a narrow stage the label takes its short form. */}
      <div className="grid h-[72px] shrink-0 grid-cols-[minmax(max-content,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
        <span data-stage-label className="pl-2 text-compact whitespace-nowrap text-text-2">
          <span className="@max-[800px]/stage:sr-only">
            {masterMode ? "Master · behind every slide" : `Slide ${index + 1} of ${count}`}
          </span>
          <span aria-hidden className="hidden @max-[800px]/stage:inline">
            {masterMode ? "Master" : `${index + 1} / ${count}`}
          </span>
        </span>
        {previewing ? <TemplateBar /> : <ContextToolbar />}
      </div>
      <SlidesCanvas />
      <div className="flex h-9 shrink-0 items-center px-6">
        <div className="min-w-0 flex-1 overflow-hidden">
          <StageHints />
        </div>
        <Tip label="Screen edge guide · Snap to the 5% margin">
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-9 aria-pressed:bg-chalk aria-pressed:text-ink"
            aria-label="Screen edge guide"
            aria-pressed={edgeGuide}
            onClick={() => studioUi.set({ edgeGuide: !edgeGuide })}
          >
            <ScanIcon />
          </Button>
        </Tip>
      </div>
      {!themeMode && <PageStrip />}
      {summaryTheme && <SummaryBar />}
    </main>
  )
}
