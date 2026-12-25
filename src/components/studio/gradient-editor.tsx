/**
 * Edits a gradient: its style, a bar of colour stops you drag, the angle, and
 * the colour of the stop you picked. `onChange` follows the colour picker's
 * `ColourStep`, so the caller can keep one undo step per gesture.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react"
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
}: {
  value: SlideGradient
  onChange: (g: SlideGradient, final: ColourStep) => void
  documentColours: string[]
}) {
  const [picked, setPicked] = useState(0)
  const selected = Math.min(picked, value.stops.length - 1)
  const bar = useRef<HTMLDivElement>(null)
  const handles = useRef<(HTMLButtonElement | null)[]>([])
  // The stop being dragged and the gradient as the drag last left it.
  const drag = useRef<{ index: number; gradient: SlideGradient; started: boolean } | null>(null)
  // The angle slider sends only values, so its drag starts at the first one
  // and ends when the pointer or key is let go. A release it never sees, such
  // as a key let go over another button, leaves it to the next gesture.
  const angleOn = useRef<SlideGradient | null>(null)
  const endAngle = () => {
    const g = angleOn.current
    angleOn.current = null
    if (g) onChange(g, "end")
  }

  const apply = (edit: Edit, final: ColourStep) => {
    // Any other gesture here ends the angle's, so its release can't close the new one.
    if (final === "start" || final === "once") angleOn.current = null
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
    let started = false
    if (handle) {
      index = Number(handle.dataset.stop)
      setPicked(index)
    } else {
      const edit = addStop(value, positionAt(e.clientX))
      index = edit.selected
      gradient = edit.gradient
      started = true
      apply(edit, "start")
    }
    drag.current = { index, gradient, started }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const edit = moveStop(d.gradient, d.index, positionAt(e.clientX))
    if (edit.gradient.stops[edit.selected]!.position === d.gradient.stops[d.index]!.position) return
    drag.current = { index: edit.selected, gradient: edit.gradient, started: true }
    apply(edit, d.started ? "move" : "start")
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (d?.started) onChange(d.gradient, "end")
  }

  const key = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.shiftKey ? 10 : 1
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault()
      e.stopPropagation()
      const at = value.stops[index]!.position + (e.key === "ArrowLeft" ? -step : step)
      const edit = moveStop(value, index, at)
      apply(edit, "once")
      queueMicrotask(() => handles.current[edit.selected]?.focus())
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault()
      e.stopPropagation()
      if (!canRemove(value)) return
      const edit = removeStop(value, index)
      apply(edit, "once")
      queueMicrotask(() => handles.current[edit.selected]?.focus())
    }
  }

  const stop = value.stops[selected]!

  return (
    <div>
      <Section title="Style">
        <div className="flex gap-2">
          {(["linear", "radial"] as const).map((type) => (
            <Chip
              key={type}
              on={value.type === type}
              onClick={() => {
                if (value.type !== type) apply({ gradient: { ...value, type }, selected }, "once")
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
            onLostPointerCapture={up}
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
            onClick={() => apply(removeStop(value, selected), "once")}
          >
            <Trash2Icon />
            Remove stop
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => apply(reverseStops(value, selected), "once")}
          >
            <ArrowLeftRightIcon />
            Reverse
          </Button>
        </div>
      </Section>
      {value.type === "linear" && (
        <div
          // A new press or key starts a new angle drag, even when the last one's
          // release went elsewhere, such as to another window.
          onPointerDownCapture={() => {
            angleOn.current = null
          }}
          onKeyDownCapture={(e) => {
            if (!e.repeat) angleOn.current = null
          }}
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
              const first = !angleOn.current
              angleOn.current = { ...value, angle }
              onChange(angleOn.current, first ? "start" : "move")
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
