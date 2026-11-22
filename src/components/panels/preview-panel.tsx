import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { StagePreview, STAGE_BODY, STAGE_FIT } from "@/components/ui/stage-preview"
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
    <div data-slot="preview-panel" className={PIECE_SHELL}>
      {/* Measured in Chrome: the title and full controls need 210px inside
          the header's padding. Below 16rem (256px) Take drops its key hint
          and arrow, so a 1280px window (288px header) keeps them and a 1024px
          one (160px) does not. The controls wrap under the title if they
          still do not fit. */}
      <PanelHeader
        title="Preview"
        className="flex-wrap"
        menu={
          <>
            <DropdownMenuItem disabled={!hasPreview} onSelect={() => scheduleActions.commitLive()}>
              <SendHorizonalIcon />
              Take
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!hasPreview} onSelect={() => scheduleActions.clearCue()}>
              <XIcon />
              Clear preview
            </DropdownMenuItem>
          </>
        }
      >
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!hasPreview}
          onClick={() => scheduleActions.clearCue()}
          title="Clear preview"
          aria-label="Clear preview"
        >
          <XIcon className="size-3.5" />
        </Button>
        <Button
          size="sm"
          disabled={!hasPreview}
          onClick={() => scheduleActions.commitLive()}
          className="h-7 gap-1.5 text-xs font-medium @max-3xs/panel-header:px-2.5"
        >
          Take
          <kbd className="rounded border border-white/25 bg-white/10 px-1 py-px text-2xs font-medium tracking-wide @max-3xs/panel-header:hidden">
            Space
          </kbd>
          <SendHorizonalIcon className="size-3.5 @max-3xs/panel-header:hidden" />
        </Button>
      </PanelHeader>
      <div className={STAGE_BODY}>
        {hasPreview ? (
          <StagePreview
            className={STAGE_FIT}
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
