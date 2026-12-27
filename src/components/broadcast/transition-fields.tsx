import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { directionMatters } from "@/lib/transition"
import type { TransitionSpec } from "@/types/transition"

/**
 * How long a transition takes, how smooth it is and which way it moves. It has
 * no store of its own and reports one-field patches through `onChange`. A
 * `none` transition has none of these.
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
      {animated && (
        <>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-text-3">Duration</label>
              <span className="text-xs text-text-3 tabular-nums">{value.durationMs}ms</span>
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
            <label className="text-xs font-medium text-text-3">Easing</label>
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
              <label className="text-xs font-medium text-text-3">Direction</label>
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
