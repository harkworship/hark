import { PanelHeader } from "@/components/ui/panel-header"
import { FIT_STAGE, StagePreview } from "@/components/ui/stage-preview"
import { Button } from "@/components/ui/button"
import { EyeIcon, SendHorizonalIcon, XIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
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
      <PanelHeader title="Preview">
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!hasPreview}
          onClick={() => useBroadcastStore.getState().setPreview(null)}
          title="Clear preview"
        >
          <XIcon className="size-3.5" />
        </Button>
        <Button
          size="sm"
          disabled={!hasPreview}
          onClick={() => scheduleActions.commitLive()}
          className="h-7 gap-1.5 bg-glacier-500 text-xs font-medium text-glacier-ink hover:bg-glacier-400 disabled:opacity-40"
        >
          Take
          <kbd className="rounded border border-white/25 bg-white/10 px-1 py-px text-[0.5625rem] font-medium tracking-wide">
            Space
          </kbd>
          <SendHorizonalIcon className="size-3.5" />
        </Button>
      </PanelHeader>
      {/* A size container, so the 16:9 stage fits the piece however a desk shapes it. */}
      <div className="[container-type:size] flex min-h-0 flex-1 items-center justify-center p-3">
        {hasPreview ? (
          <StagePreview
            className={FIT_STAGE}
            theme={activeTheme}
            verse={preview}
            media={previewMedia}
            slide={previewSlide}
          />
        ) : (
          <EmptyState
            icon={EyeIcon}
            title="Nothing in Preview"
            detail="Add something to the schedule, or search for a verse."
          />
        )}
      </div>
    </div>
  )
}
