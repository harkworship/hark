import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { TransitionPreview } from "@/components/broadcast/transition-preview"
import { directionMatters } from "@/lib/transition"
import type { TransitionSpec, TransitionType } from "@/types/transition"

const TYPE_OPTIONS: { value: TransitionType; label: string }[] = [
  { value: "none", label: "None (cut)" },
  { value: "fade", label: "Fade" },
  { value: "crossfade", label: "Crossfade" },
  { value: "slide", label: "Slide" },
  { value: "zoom", label: "Zoom" },
  { value: "wipe", label: "Wipe" },
  { value: "cover", label: "Cover" },
  { value: "uncover", label: "Uncover" },
  { value: "flip", label: "Flip (3D)" },
  { value: "dissolve", label: "Dissolve" },
  { value: "iris", label: "Iris" },
]

/**
 * Transition editor for type, duration, easing and direction. It has no store
 * of its own and reports one-field patches through `onChange`, so each caller
 * connects it to the theme, the presentation master or slide, or the global
 * default. A `none` transition hides everything but the type.
 */
export function TransitionFields({
  value,
  onChange,
}: {
  value: TransitionSpec
  onChange: (patch: Partial<TransitionSpec>) => void
}) {
  const animated = value.type !== "none"

  return (
    <div className="flex flex-col gap-3">
      <TransitionPreview transition={value} />
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-medium text-muted-foreground">Type</label>
        <Select value={value.type} onValueChange={(v) => onChange({ type: v as TransitionType })}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TYPE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {animated && (
        <>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-muted-foreground">Duration</label>
              <span className="text-xs text-muted-foreground tabular-nums">
                {value.durationMs}ms
              </span>
            </div>
            <Slider
              min={100}
              max={2000}
              step={50}
              value={[value.durationMs]}
              onValueChange={([v]) => onChange({ durationMs: v })}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">Easing</label>
            <Select
              value={value.easing}
              onValueChange={(v) => onChange({ easing: v as TransitionSpec["easing"] })}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="linear">Linear</SelectItem>
                <SelectItem value="ease-in">Ease In</SelectItem>
                <SelectItem value="ease-out">Ease Out</SelectItem>
                <SelectItem value="ease-in-out">Ease In-Out</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {directionMatters(value.type) && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">Direction</label>
              <Select
                value={value.direction}
                onValueChange={(v) => onChange({ direction: v as TransitionSpec["direction"] })}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="up">Up</SelectItem>
                  <SelectItem value="down">Down</SelectItem>
                  <SelectItem value="left">Left</SelectItem>
                  <SelectItem value="right">Right</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </>
      )}
    </div>
  )
}
