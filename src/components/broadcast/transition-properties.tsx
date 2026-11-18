import { useBroadcastStore } from "@/stores/broadcast-store"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

/**
 * Theme Designer "Motion" tab — edits the broadcast theme's `transition` (played
 * when the live output changes to content using this theme) and its progressive
 * text reveal (the verse builds in line-by-line after the transition).
 */
export function TransitionProperties() {
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const update = useBroadcastStore((s) => s.updateDraftNested)

  if (!draftTheme) return null
  const reveal = draftTheme.textReveal ?? { unit: "none" as const, durationMs: 1200 }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[0.6875rem] leading-snug text-muted-foreground">
        How the live output animates in when switching to this theme&apos;s content.
      </p>
      <TransitionFields
        value={draftTheme.transition}
        onChange={(patch) => {
          for (const [k, v] of Object.entries(patch)) update(`transition.${k}`, v)
        }}
      />

      {/* Text reveal — the verse text builds in after the transition. */}
      <div className="flex flex-col gap-3 border-t border-border pt-3">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-muted-foreground">Text reveal</label>
          <Select
            value={reveal.unit}
            onValueChange={(v) => update("textReveal", { ...reveal, unit: v })}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              <SelectItem value="line">Line by line</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {reveal.unit !== "none" && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-muted-foreground">Reveal duration</label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {reveal.durationMs}ms
              </span>
            </div>
            <Slider
              min={300}
              max={4000}
              step={100}
              value={[reveal.durationMs]}
              onValueChange={([v]) => update("textReveal", { ...reveal, durationMs: v })}
            />
          </div>
        )}
        <p className="text-[0.6875rem] leading-snug text-muted-foreground">
          The verse text builds in line-by-line once the transition settles.
        </p>
      </div>
    </div>
  )
}
