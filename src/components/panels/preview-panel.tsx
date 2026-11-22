import { PanelHeader, PieceMenu, PIECE_CARD } from "@/components/ui/panel-header"
import { StagePreview, STAGE_BODY, STAGE_FIT } from "@/components/ui/stage-preview"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon, EyeIcon, XIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useBroadcastStore, scheduleActions } from "@/stores"
import { pickThemeForKind } from "@/stores/broadcast-store"
import { cn } from "@/lib/utils"

/** The monitor's edge: a hairline on the black slide area, 14 px radius. */
export const MONITOR = "relative overflow-hidden rounded-chip border border-hairline bg-black"

/**
 * Preview shows what the operator is lining up. Selecting a verse, stanza,
 * schedule item or detection stages it here. Nothing reaches the live output
 * until Show copies Preview to Program, from the button or Space and Enter.
 * The key binding lives in the global `useScheduleKeys` hook.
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
    <div data-slot="preview-panel" className={PIECE_CARD}>
      <PanelHeader title="Preview">
        <PieceMenu label="Preview options">
          <DropdownMenuItem disabled={!hasPreview} onSelect={() => scheduleActions.clearCue()}>
            <XIcon />
            Clear preview
          </DropdownMenuItem>
        </PieceMenu>
      </PanelHeader>
      <div data-slot="preview-monitor" className={cn(STAGE_BODY, "pt-0 pb-3")}>
        {hasPreview ? (
          <div className={cn(MONITOR, "aspect-video", STAGE_FIT)}>
            <StagePreview
              className="size-full rounded-none"
              theme={activeTheme}
              verse={preview}
              media={previewMedia}
              slide={previewSlide}
            />
            <Badge className="absolute top-3 left-3">Next</Badge>
          </div>
        ) : (
          <EmptyState
            icon={EyeIcon}
            title="Nothing in Preview"
            detail="Add something to the schedule, or search for a verse."
          />
        )}
      </div>
      <div data-slot="preview-controls" className="flex shrink-0 items-center gap-2 px-4 pb-4">
        <Button
          disabled={!hasPreview}
          onClick={() => scheduleActions.commitLive()}
          aria-keyshortcuts="Space Enter"
          title="Show on screen (Space)"
        >
          <ArrowUpRightIcon />
          Show
          <kbd className="font-sans text-compact font-semibold opacity-70">↵</kbd>
        </Button>
        <Button
          variant="secondary"
          size="icon"
          onClick={() => scheduleActions.prevItem()}
          title="Previous item (←)"
          aria-label="Previous item"
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="secondary"
          size="icon"
          onClick={() => scheduleActions.nextItem()}
          title="Next item (→)"
          aria-label="Next item"
        >
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  )
}
