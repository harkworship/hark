import { PanelHeader } from "@/components/ui/panel-header"
import { StagePreview } from "@/components/ui/stage-preview"
import { Button } from "@/components/ui/button"
import { SendHorizonalIcon, XIcon } from "lucide-react"
import { useBroadcastStore, scheduleActions } from "@/stores"
import { pickThemeForKind } from "@/stores/broadcast-store"

/**
 * Preview shows what the operator is lining up. Selecting a verse, stanza,
 * schedule item or detection stages it here. Nothing reaches the live output
 * until Take copies Preview to Program, from the header button or Spacebar.
 * The Spacebar binding lives in the global `useScheduleKeys` hook.
 */
export function PreviewPanel() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const previewKind = useBroadcastStore((s) => s.previewKind)
  const preview = useBroadcastStore((s) => s.preview)
  const previewMedia = useBroadcastStore((s) => s.previewMedia)
  const previewSlide = useBroadcastStore((s) => s.previewSlide)

  const activeTheme = pickThemeForKind(themes, scriptureThemeId, songThemeId, previewKind)
  const hasPreview = preview !== null || previewMedia !== null || previewSlide !== null

  return (
    <div
      data-slot="preview-panel"
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-card-edge bg-card"
    >
      {/* At the 1024px minimum window Preview can be about 160px wide. Below
          the header's md width Take drops its key hint and arrow, and the
          controls wrap under the title if they still do not fit. */}
      <PanelHeader title="Preview" className="flex-wrap py-1.5 @max-md/panel-header:gap-1">
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!hasPreview}
          onClick={scheduleActions.clearPreview}
          title="Clear preview"
          aria-label="Clear preview"
        >
          <XIcon className="size-3.5" />
        </Button>
        <Button
          size="sm"
          disabled={!hasPreview}
          onClick={() => scheduleActions.commitLive()}
          className="h-7 gap-1.5 text-xs font-medium @max-md/panel-header:px-2.5"
        >
          Take
          <kbd className="rounded border border-white/25 bg-white/10 px-1 py-px text-[0.5625rem] font-medium tracking-wide @max-md/panel-header:hidden">
            Space
          </kbd>
          <SendHorizonalIcon className="size-3.5 @max-md/panel-header:hidden" />
        </Button>
      </PanelHeader>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3">
        <StagePreview
          theme={activeTheme}
          verse={preview}
          media={previewMedia}
          slide={previewSlide}
        />
      </div>
    </div>
  )
}
