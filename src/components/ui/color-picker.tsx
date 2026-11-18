import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { parseColorOpacity, buildColorWithOpacity } from "@/lib/color-utils"
import { cn } from "@/lib/utils"

interface ColorPickerWithOpacityProps {
  /** `#RRGGBB` or `#RRGGBBAA`. */
  value: string
  onChange: (value: string) => void
  /** Hide the opacity slider when the color is always opaque. */
  showOpacity?: boolean
  className?: string
}

/**
 * Native color swatch, hex field and optional opacity slider for one
 * `#RRGGBB` or `#RRGGBBAA` string. The theme designer and the presentation
 * inspector both use it.
 */
export function ColorPickerWithOpacity({
  value,
  onChange,
  showOpacity = true,
  className,
}: ColorPickerWithOpacityProps) {
  const { hex, opacity } = parseColorOpacity(value)

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={hex}
          onChange={(e) => onChange(buildColorWithOpacity(e.target.value, opacity))}
          className="h-7 w-8 cursor-pointer rounded border border-control-line bg-transparent p-0.5 hover:border-field-edge"
        />
        <Input
          value={hex}
          onChange={(e) => {
            const v = e.target.value
            if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(buildColorWithOpacity(v, opacity))
          }}
          className="h-7 w-24 font-mono text-xs"
        />
      </div>
      {showOpacity && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">Opacity</span>
            <span className="text-[11px] text-muted-foreground tabular-nums">{opacity}%</span>
          </div>
          <Slider
            min={0}
            max={100}
            step={1}
            value={[opacity]}
            onValueChange={([v]) => onChange(buildColorWithOpacity(hex, v))}
          />
        </div>
      )}
    </div>
  )
}
