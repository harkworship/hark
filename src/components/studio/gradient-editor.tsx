/**
 * Edits a gradient: its style, a bar of colour stops you drag, the angle, and
 * the colour of the stop you picked. `onChange` follows the colour picker's
 * `ColourStep`, so the caller can keep one undo step per gesture.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { ArrowLeftRightIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { gradientCss } from "@/lib/slide-style"
import type { SlideGradient } from "@/types/presentation"
import { ColourPicker, type ColourStep } from "./colour-picker"
import { SliderRow } from "./fields"
import { Chip, Section } from "./shell"
import {
  addStop,
  canRemove,
  moveStop,
  removeStop,
  reverseStops,
  setStopColour,
  type Edit,
} from "./gradient"

const barCss = (g: SlideGradient) => gradientCss({ ...g, type: "linear", angle: 90 })

export function GradientEditor({
  value,
  onChange,
  documentColours,
  scope = "",
}: {
  value: SlideGradient
  onChange: (g: SlideGradient, final: ColourStep) => void
  documentColours: string[]
  /** What the editor edits. When it changes, a drag going on stops without writing. */
  scope?: string
}) {
  const [picked, setPicked] = useState(0)
  const selected = Math.min(picked, value.stops.length - 1)
  const bar = useRef<HTMLDivElement>(null)
  const handles = useRef<(HTMLButtonElement | null)[]>([])
  // The stop being dragged and the gradient as the drag last left it.
  const drag = useRef<{ index: number; gradient: SlideGradient; moved: boolean } | null>(null)

  // The angle slider has no end callback, so its last value waits for the release.
  // A drag can also end with no release, when the window loses focus mid-drag.
  // Ending it then keeps a stale angle from landing on top of later edits.
  // A closing editor writes nothing: its edit is already on show. The caller
  // drops the end of a drag an undo took away.
  const angleEdit = useRef<SlideGradient | null>(null)
  const latest = useRef(onChange)
  useLayoutEffect(() => {
    latest.current = onChange
  })
  // Each drag holds the gradient it started on, which isn't the one now on show.
  useLayoutEffect(() => {
    drag.current = null
    angleEdit.current = null
  }, [scope])
  const finish = useCallback((g: SlideGradient) => latest.current(g, "end"), [])
  const endAngle = useCallback(
    (closing = false) => {
      const g = angleEdit.current
      angleEdit.current = null
      if (g && !closing) finish(g)
    },
    [finish],
  )
  useEffect(() => {
    const blur = () => endAngle()
    window.addEventListener("blur", blur)
    return () => {
      window.removeEventListener("blur", blur)
      endAngle(true)
    }
  }, [endAngle])

  const apply = (edit: Edit, final: ColourStep) => {
    setPicked(edit.selected)
    onChange(edit.gradient, final)
  }
  const positionAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect()
    return ((clientX - r.left) / r.width) * 100
  }

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const handle = (e.target as HTMLElement).closest<HTMLElement>("[data-stop]")
    let index: number
    let gradient = value
    let moved = false
    if (handle) {
      index = Number(handle.dataset.stop)
      setPicked(index)
    } else {
      const edit = addStop(value, positionAt(e.clientX))
      index = edit.selected
      gradient = edit.gradient
      moved = true
      apply(edit, false)
    }
    drag.current = { index, gradient, moved }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const edit = moveStop(d.gradient, d.index, positionAt(e.clientX))
    if (edit.gradient.stops[edit.selected].position === d.gradient.stops[d.index].position) return
    drag.current = { index: edit.selected, gradient: edit.gradient, moved: true }
    apply(edit, false)
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (d?.moved) finish(d.gradient)
  }

  const key = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.shiftKey ? 10 : 1
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault()
      e.stopPropagation()
      const at = value.stops[index].position + (e.key === "ArrowLeft" ? -step : step)
      const edit = moveStop(value, index, at)
      apply(edit, true)
      queueMicrotask(() => handles.current[edit.selected]?.focus())
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault()
      e.stopPropagation()
      if (!canRemove(value)) return
      const edit = removeStop(value, index)
      apply(edit, true)
      queueMicrotask(() => handles.current[edit.selected]?.focus())
    }
  }

  const stop = value.stops[selected]

  return (
    <div>
      <Section title="Style">
        <div className="flex gap-2">
          {(["linear", "radial"] as const).map((type) => (
            <Chip
              key={type}
              on={value.type === type}
              onClick={() => {
                if (value.type !== type) onChange({ ...value, type }, true)
              }}
            >
              {type === "linear" ? "Linear" : "Radial"}
            </Chip>
          ))}
        </div>
      </Section>
      <Section title="Colour stops">
        <div className="px-3">
          <div
            ref={bar}
            className="relative h-9 cursor-copy touch-none select-none"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <div
              aria-hidden
              className="absolute inset-x-0 top-1/2 h-7 -translate-y-1/2 rounded-md border border-control-line"
              style={{ background: barCss(value) }}
            />
            {value.stops.map((s, i) => (
              <button
                key={i}
                type="button"
                ref={(el) => {
                  handles.current[i] = el
                }}
                data-stop={i}
                aria-label={`Stop ${i + 1}, ${s.position}%`}
                aria-pressed={i === selected}
                onKeyDown={(e) => key(e, i)}
                onFocus={() => setPicked(i)}
                className="group absolute top-0 flex size-9 -translate-x-1/2 cursor-grab items-center justify-center rounded-full outline-none active:cursor-grabbing"
                style={{ left: `${s.position}%` }}
              >
                <span
                  aria-hidden
                  className={cn(
                    "rounded-full border-chalk shadow-lifted outline outline-1 outline-ink/60 group-focus-visible:shadow-focus",
                    i === selected ? "size-6 border-[3px]" : "size-5 border-2",
                  )}
                  style={{ background: s.color }}
                />
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!canRemove(value)}
            onClick={() => apply(removeStop(value, selected), true)}
          >
            <Trash2Icon />
            Remove stop
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => apply(reverseStops(value, selected), true)}
          >
            <ArrowLeftRightIcon />
            Reverse
          </Button>
        </div>
      </Section>
      {value.type === "linear" && (
        <div
          onPointerUp={() => endAngle()}
          onPointerCancel={() => endAngle()}
          onLostPointerCapture={() => endAngle()}
          onKeyUp={() => endAngle()}
        >
          <SliderRow
            label="Angle"
            value={value.angle}
            min={0}
            max={360}
            unit="°"
            onChange={(angle) => {
              angleEdit.current = { ...value, angle }
              onChange(angleEdit.current, false)
            }}
          />
        </div>
      )}
      <Section title="Stop colour">
        <ColourPicker
          value={stop.color}
          onChange={(hex, final) => apply(setStopColour(value, selected, hex), final)}
          documentColours={documentColours}
        />
      </Section>
    </div>
  )
}
