import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ColorPickerWithOpacity } from "@/components/ui/color-picker"
import type { SlideShadow, SlideGradient } from "@/types"

/** Labelled control wrapper for the editor and designer inspectors. */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/** Shadow toggle, color, offset and blur. Driven by props so any model can use it. */
export function ShadowControls({
  shadow,
  onChange,
}: {
  shadow: SlideShadow | null
  onChange: (s: SlideShadow | null) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-xs font-medium">
        <input
          type="checkbox"
          checked={!!shadow}
          onChange={(e) =>
            onChange(e.target.checked ? { color: "#000000cc", blur: 16, x: 0, y: 8 } : null)
          }
        />
        Shadow
      </label>
      {shadow && (
        <>
          <ColorPickerWithOpacity
            value={shadow.color}
            onChange={(v) => onChange({ ...shadow, color: v })}
          />
          <Field label={`Offset X ${shadow.x}`}>
            <Slider
              min={-100}
              max={100}
              step={1}
              value={[shadow.x]}
              onValueChange={([v]) => onChange({ ...shadow, x: v })}
            />
          </Field>
          <Field label={`Offset Y ${shadow.y}`}>
            <Slider
              min={-100}
              max={100}
              step={1}
              value={[shadow.y]}
              onValueChange={([v]) => onChange({ ...shadow, y: v })}
            />
          </Field>
          <Field label={`Blur ${shadow.blur}`}>
            <Slider
              min={0}
              max={120}
              step={1}
              value={[shadow.blur]}
              onValueChange={([v]) => onChange({ ...shadow, blur: v })}
            />
          </Field>
        </>
      )}
    </div>
  )
}

/** Linear or radial gradient editor for type, angle, center, size and stops. Driven by props. */
export function GradientEditor({
  value,
  onChange,
}: {
  value: SlideGradient
  onChange: (g: SlideGradient) => void
}) {
  const g = value
  const set = (patch: Partial<SlideGradient>) => onChange({ ...g, ...patch })
  const radial = g.type === "radial"
  const circle = (g.shape ?? "ellipse") === "circle"

  return (
    <div className="flex flex-col gap-2">
      <Field label="Gradient">
        <Select value={g.type} onValueChange={(v) => set({ type: v as SlideGradient["type"] })}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="linear" className="text-xs">
              Linear
            </SelectItem>
            <SelectItem value="radial" className="text-xs">
              Radial
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>

      {!radial ? (
        <Field label={`Angle ${g.angle ?? 0}°`}>
          <Slider
            min={0}
            max={360}
            step={1}
            value={[g.angle ?? 0]}
            onValueChange={([v]) => set({ angle: v })}
          />
        </Field>
      ) : (
        <>
          <Field label="Shape">
            <Select
              value={g.shape ?? "ellipse"}
              onValueChange={(v) => set({ shape: v as "ellipse" | "circle" })}
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ellipse" className="text-xs">
                  Ellipse (fills box)
                </SelectItem>
                <SelectItem value="circle" className="text-xs">
                  Circle (true)
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label={`Center X ${g.cx ?? 50}%`}>
            <Slider
              min={0}
              max={100}
              step={1}
              value={[g.cx ?? 50]}
              onValueChange={([v]) => set({ cx: v })}
            />
          </Field>
          <Field label={`Center Y ${g.cy ?? 50}%`}>
            <Slider
              min={0}
              max={100}
              step={1}
              value={[g.cy ?? 50]}
              onValueChange={([v]) => set({ cy: v })}
            />
          </Field>
          {!circle && (
            <Field label={`Size ${g.radius ?? 50}%`}>
              <Slider
                min={5}
                max={150}
                step={1}
                value={[g.radius ?? 50]}
                onValueChange={([v]) => set({ radius: v })}
              />
            </Field>
          )}
        </>
      )}

      {g.stops.map((stop, i) => (
        <div key={i} className="flex flex-col gap-1 rounded-md border border-border p-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">Stop {i + 1}</span>
            {g.stops.length > 2 && (
              <button
                className="text-[11px] text-muted-foreground hover:text-warning"
                onClick={() => set({ stops: g.stops.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
            )}
          </div>
          <ColorPickerWithOpacity
            value={stop.color}
            onChange={(v) =>
              set({ stops: g.stops.map((s, j) => (j === i ? { ...s, color: v } : s)) })
            }
          />
          <Field label={`Position ${stop.position}%`}>
            <Slider
              min={0}
              max={100}
              step={1}
              value={[stop.position]}
              onValueChange={([v]) =>
                set({ stops: g.stops.map((s, j) => (j === i ? { ...s, position: v } : s)) })
              }
            />
          </Field>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        onClick={() => {
          const last = g.stops[g.stops.length - 1]
          set({ stops: [...g.stops, { color: last?.color ?? "#ffffff", position: 100 }] })
        }}
      >
        + Add stop
      </Button>
    </div>
  )
}
