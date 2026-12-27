import { PanelHeader } from "@/components/ui/panel-header"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import {
  Monitor,
  MONITOR_CONTENT,
  MONITOR_CONTROLS,
  MONITOR_HEADER,
  MONITOR_SHELL,
  NextTag,
} from "@/components/ui/monitor"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { summaryDeck, summaryDeckOf, summaryLabel, useSummaryDeck } from "@/engine/summary-deck"
import { SummaryThemePicker } from "@/components/sermon/summary-theme-picker"
import { ArrowUpRightIcon, CornerDownLeftIcon, XIcon } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { useBroadcastStore, scheduleActions } from "@/stores"
import { pickThemeForKind } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { isNonWide } from "@/lib/screen-geometry"

/**
 * Preview shows what the operator is lining up. Selecting a verse, stanza,
 * schedule item or detection stages it here. Nothing reaches the live output
 * until Show (Take) copies Preview to Program, from the button under the
 * monitor or Space and Enter. The Slides piece steps what is cued, and the
 * keys live in the global keymap.
 */
export function PreviewPanel() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const previewKind = useBroadcastStore((s) => s.previewKind)
  const preview = useBroadcastStore((s) => s.preview)
  const previewMedia = useBroadcastStore((s) => s.previewMedia)
  const previewSlide = useBroadcastStore((s) => s.previewSlide)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const screenSize = isNonWide(monitorSize) ? monitorSize : undefined

  const activeTheme = pickThemeForKind(themes, scriptureThemeId, songThemeId, previewKind)
  const newWording = useSummaryDeck(
    (s) => s.newWording !== null && s.newWording === previewSlide?.id,
  )
  const pointLabel = summaryLabel(previewSlide?.id)
  const summaryId = summaryDeckOf(previewSlide?.id)
  const deckOwn = useSummaryDeck((s) => (summaryId ? (s.decks[summaryId]?.themeId ?? null) : null))
  const soundOn = useSettingsStore((s) => s.soundBackground)
  const soundOff = previewMedia?.kind === "sound" && !soundOn
  const hasPreview = preview !== null || previewMedia !== null || previewSlide !== null

  return (
    <div data-slot="preview-panel" className={MONITOR_SHELL}>
      <PanelHeader
        title="Preview"
        className={MONITOR_HEADER}
        menu={
          <DropdownMenuItem disabled={!hasPreview} onSelect={() => scheduleActions.clearCue()}>
            <XIcon />
            Clear preview
          </DropdownMenuItem>
        }
      />
      <div data-slot="preview-content" className={MONITOR_CONTENT}>
        <Monitor
          tag={
            hasPreview &&
            !soundOff && (
              <span className="flex gap-1.5">
                <NextTag />
                {pointLabel && <Badge data-slot="point-tag">{pointLabel}</Badge>}
                {newWording && <Badge data-slot="new-wording-tag">New wording</Badge>}
              </span>
            )
          }
        >
          {soundOff ? (
            <EmptyState
              object="sound"
              title="Sound background is off"
              detail="Turn it on in Settings to use it here."
              compact
              className="piece-strip:justify-center"
            >
              <Button
                variant="outline"
                size="sm"
                title="Turn on the sound background"
                onClick={() => useSettingsStore.getState().setSoundBackground(true)}
              >
                Turn on
              </Button>
            </EmptyState>
          ) : hasPreview ? (
            <StagePreview
              className={screenSize ? "ring-1 ring-white/25" : STAGE_FIT}
              screenSize={screenSize}
              theme={activeTheme}
              verse={preview}
              media={previewMedia}
              slide={previewSlide}
            />
          ) : (
            <EmptyState
              object="empty"
              title="Nothing in Preview"
              detail="Add something to the schedule, or search for a verse."
              compact
              className="piece-strip:hidden"
            />
          )}
        </Monitor>
        <div data-slot="preview-controls" className={MONITOR_CONTROLS}>
          {/* Show is Take. Its icons and the key hint step aside in a narrow
              piece; the word stays. With no room for the word, it is a circle
              with the arrow and keeps its name for screen readers. */}
          <Button
            disabled={!hasPreview || soundOff}
            onClick={() => scheduleActions.commitLive()}
            title="Show (Enter)"
            className="@max-[224px]/controls:px-3.5 @max-[80px]/controls:size-9! @max-[80px]/controls:px-0!"
          >
            <ArrowUpRightIcon className="size-4 @max-[224px]/controls:hidden @max-[80px]/controls:block" />
            <span className="@max-[80px]/controls:sr-only">Show</span>
            <CornerDownLeftIcon aria-hidden className="size-4 @max-[224px]/controls:hidden" />
          </Button>
          {summaryId && (
            <SummaryThemePicker
              own={deckOwn}
              prefix="Theme · "
              variant="secondary"
              className="max-w-[10rem] @max-[224px]/controls:hidden"
              onPick={(id) => summaryDeck.setTheme(summaryId, id)}
            />
          )}
          <span
            data-slot="preview-key-hint"
            className="hidden text-sm leading-[1.3] font-semibold whitespace-nowrap text-text-2 @min-[448px]/controls:inline"
          >
            or press Enter
          </span>
        </div>
      </div>
    </div>
  )
}
