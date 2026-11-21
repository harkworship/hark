/** Small Studio form controls: slider rows, number fields, a stepper and tiles. */
import { useId, useRef, useState, type ReactNode } from "react"
import { MinusIcon, PlusIcon } from "lucide-react"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

const MINUS = "−"

/** Show a number with a true minus sign. */
function signed(n: number): string {
  return n < 0 ? `${MINUS}${Math.abs(n)}` : String(n)
}

/**
 * A labelled slider. `onStart` runs once per drag or key press, just before
 * its first change, so the caller can take one undo step. Then `onChange`
 * runs live without history.
 */
export function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  centre,
  disabled,
  onStart,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  /** Draw a tick at this value, for sliders that run both ways from zero. */
  centre?: number
  disabled?: boolean
  onStart: () => void
  onChange: (v: number) => void
}) {
  const id = useId()
  // A press arms the undo step and the first real change takes it, so a press
  // that changes nothing leaves undo and redo alone.
  const armed = useRef(false)
  const arm = () => {
    armed.current = true
  }
  return (
    <div className="mt-3">
      <div className="mb-1.5 flex items-center justify-between text-[14px]">
        <span id={id} className="text-text-2">
          {label}
        </span>
        <span className="text-text tabular-nums">
          {signed(Math.round(value * 10) / 10)}
          {unit}
        </span>
      </div>
      <div
        className="relative"
        onPointerDownCapture={arm}
        onKeyDownCapture={(e) =>
          e.key.startsWith("Arrow") ||
          e.key === "Home" ||
          e.key === "End" ||
          e.key.startsWith("Page")
            ? arm()
            : undefined
        }
      >
        {centre !== undefined && (
          <span
            aria-hidden
            className="absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-text-3"
            style={{ left: `${((centre - min) / (max - min)) * 100}%` }}
          />
        )}
        <Slider
          aria-labelledby={id}
          value={[value]}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          onValueChange={(v) => {
            if (armed.current) onStart()
            armed.current = false
            onChange(v[0])
          }}
        />
      </div>
    </div>
  )
}

/**
 * A number box that commits on Enter or blur. Arrow keys step it (Shift for 10).
 * Esc puts the shown value back and goes on to the side panel, which closes.
 */
export function NumberField({
  label,
  value,
  onCommit,
  unit,
  min,
  max,
  className,
  disabled,
}: {
  label: string
  value: number
  onCommit: (v: number) => void
  unit?: string
  min?: number
  max?: number
  className?: string
  disabled?: boolean
}) {
  const shown = String(Math.round(value))
  const [draft, setDraft] = useState(shown)
  const [seen, setSeen] = useState(shown)
  if (shown !== seen) {
    setSeen(shown)
    setDraft(shown)
  }
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n))
  // An unchanged box commits nothing, so a blur adds no empty undo step.
  const commit = (raw: string) => {
    const n = Number(raw.replace(MINUS, "-"))
    if (!Number.isFinite(n) || raw === shown) return setDraft(shown)
    const next = clamp(Math.round(n))
    if (next === value) setDraft(shown)
    else onCommit(next)
  }
  return (
    <label
      className={cn(
        "flex h-10 items-center gap-2 rounded-full bg-control px-3 has-disabled:opacity-50",
        className,
      )}
    >
      <span className="text-[13px] text-text-3">{label}</span>
      <input
        inputMode="numeric"
        value={draft}
        aria-label={label}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // Written to the box too, so a blur as the panel closes commits nothing.
            e.currentTarget.value = shown
            setDraft(shown)
            return
          }
          e.stopPropagation()
          if (e.key === "Enter") commit(e.currentTarget.value)
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault()
            const n = clamp(
              Math.round(value) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1),
            )
            // At a limit nothing moves, so nothing commits and redo is kept.
            if (n !== value) onCommit(n)
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-text tabular-nums outline-none"
      />
      {unit && <span className="text-[13px] text-text-3">{unit}</span>}
    </label>
  )
}

/** − value + with an editable middle. */
export function Stepper({
  label,
  value,
  step = 1,
  min,
  max,
  onChange,
  format = (v) => String(v),
}: {
  label: string
  value: number
  step?: number
  min: number
  max: number
  onChange: (v: number) => void
  format?: (v: number) => string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  // Esc drops the draft. The blur that follows runs before the drop renders,
  // so it reads this instead.
  const dropped = useRef(false)
  const clamp = (n: number) => Math.min(max, Math.max(min, n))
  const commit = () => {
    if (dropped.current) {
      dropped.current = false
      return setDraft(null)
    }
    if (draft === null) return
    const n = Number(draft)
    if (Number.isFinite(n) && n > 0 && clamp(Math.round(n)) !== value)
      onChange(clamp(Math.round(n)))
    setDraft(null)
  }
  return (
    <div
      className="flex h-10 items-center rounded-full bg-control-hover/60"
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        aria-label={`Smaller ${label.toLowerCase()}`}
        disabled={value <= min}
        onClick={() => onChange(clamp(value - step))}
        className="flex size-10 items-center justify-center rounded-full outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:opacity-40"
      >
        <MinusIcon className="size-4" />
      </button>
      <input
        aria-label={label}
        inputMode="numeric"
        value={draft ?? format(value)}
        onFocus={(e) => {
          setDraft(String(value))
          e.currentTarget.select()
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") e.currentTarget.blur()
          if (e.key === "Escape") {
            dropped.current = true
            e.currentTarget.blur()
          }
        }}
        className="h-full w-10 bg-transparent text-center text-[14px] text-text tabular-nums outline-none"
      />
      <button
        type="button"
        aria-label={`Bigger ${label.toLowerCase()}`}
        disabled={value >= max}
        onClick={() => onChange(clamp(value + step))}
        className="flex size-10 items-center justify-center rounded-full outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:opacity-40"
      >
        <PlusIcon className="size-4" />
      </button>
    </div>
  )
}

/** A square preset tile with a caption. Chalk ring when picked. */
export function Tile({
  label,
  on,
  onClick,
  children,
  className,
}: {
  label: string
  on?: boolean
  onClick: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "group flex flex-col items-center gap-1.5 rounded-tile outline-none focus-visible:shadow-focus",
        className,
      )}
    >
      <span
        className={cn(
          "flex aspect-square w-full items-center justify-center overflow-hidden rounded-[18px] bg-control ring-offset-2 ring-offset-surface group-hover:bg-control-hover",
          on && "ring-2 ring-chalk",
        )}
      >
        {children}
      </span>
      <span className={cn("text-[13px] text-text-2", on && "font-semibold text-text")}>
        {label}
      </span>
    </button>
  )
}

export function SwitchRow({
  label,
  checked,
  onChange,
  helper,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  helper?: string
}) {
  const id = useId()
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-[14px] text-text">
          {label}
        </label>
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
      </div>
      {helper && <p className="mt-1.5 text-[13px] text-text-3">{helper}</p>}
    </div>
  )
}
