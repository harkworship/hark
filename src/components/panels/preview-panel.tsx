import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import {
  CIRCLE_DARK,
  Monitor,
  MONITOR_CONTENT,
  MONITOR_CONTROLS,
  NextTag,
} from "@/components/ui/monitor"
import { Button } from "@/components/ui/button"
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  EyeIcon,
  XIcon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useBroadcastStore, useScheduleStore, scheduleActions } from "@/stores"
import { pickThemeForKind } from "@/stores/broadcast-store"

/**
 * Preview shows what the operator is lining up. Selecting a verse, stanza,
 * schedule item or detection stages it here. Nothing reaches the live output
 * until Show (Take) copies Preview to Program, from the button under the
 * monitor or Space and Enter. ◀ ▶ cue the schedule's previous and next item,
 * as ← and → do. The keys live in the global keymap.
 */
export function PreviewPanel() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const previewKind = useBroadcastStore((s) => s.previewKind)
  const preview = useBroadcastStore((s) => s.preview)
  const previewMedia = useBroadcastStore((s) => s.previewMedia)
  const previewSlide = useBroadcastStore((s) => s.previewSlide)

  const itemCount = useScheduleStore((s) => s.items.length)
  const activeIndex = useScheduleStore((s) => s.items.findIndex((i) => i.id === s.activeItemId))
  // With no item chosen, → cues the first one and ← has nowhere to go.
  const canPrevItem = activeIndex > 0
  const canNextItem = itemCount > 0 && activeIndex < itemCount - 1

  const activeTheme = pickThemeForKind(themes, scriptureThemeId, songThemeId, previewKind)
  const hasPreview = preview !== null || previewMedia !== null || previewSlide !== null

  return (
    <div data-slot="preview-panel" className={PIECE_SHELL}>
      <PanelHeader
        title="Preview"
        menu={
          <DropdownMenuItem disabled={!hasPreview} onSelect={() => scheduleActions.clearCue()}>
            <XIcon />
            Clear preview
          </DropdownMenuItem>
        }
      />
      <div data-slot="preview-content" className={MONITOR_CONTENT}>
        <Monitor tag={hasPreview && <NextTag />}>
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
              compact
            />
          )}
        </Monitor>
        <div data-slot="preview-controls" className={MONITOR_CONTROLS}>
          {/* Show is Take. Its icons and the key hint step aside in a narrow
              piece; the word stays. The arrows follow it 16 apart, where the
              Figma row's spacer leaves them, not at the far end. */}
          <Button
            disabled={!hasPreview}
            onClick={() => scheduleActions.commitLive()}
            title="Show (Enter)"
            className="@max-[14rem]/controls:px-3.5"
          >
            <ArrowUpRightIcon className="size-4 @max-[14rem]/controls:hidden" />
            Show
            <CornerDownLeftIcon aria-hidden className="size-4 @max-[14rem]/controls:hidden" />
          </Button>
          <span
            data-slot="preview-key-hint"
            className="hidden text-sm leading-[1.3] font-semibold whitespace-nowrap text-text-2 @min-[28rem]/controls:inline"
          >
            or press Enter
          </span>
          <Button
            variant="secondary"
            size="icon"
            className={`ml-2 ${CIRCLE_DARK}`}
            disabled={!canPrevItem}
            onClick={() => scheduleActions.prevItem()}
            title="Previous item (←)"
            aria-label="Previous item"
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            className={CIRCLE_DARK}
            disabled={!canNextItem}
            onClick={() => scheduleActions.nextItem()}
            title="Next item (→)"
            aria-label="Next item"
          >
            <ChevronRightIcon />
          </Button>
        </div>
      </div>
    </div>
  )
}
