/**
 * The Studio colour picker: document and default swatches, a
 * saturation-brightness square, a hue strip and a hex field. Pick from slide
 * uses the webview's eyedropper where there is one, and else reads the
 * Studio's own slide.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { PipetteIcon, PlusIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { DEFAULT_SWATCHES, hexToHsv, hsvToHex, normalizeHex, type Hsv } from "./colour"
import { Section } from "./shell"
import { canSampleSlide } from "./dropper"
import { DropperOverlay } from "./dropper-overlay"

interface EyeDropperLike {
  open: () => Promise<{ sRGBHex: string }>
}

function eyeDropper(): (new () => EyeDropperLike) | null {
  const w = window as unknown as { EyeDropper?: new () => EyeDropperLike }
  return typeof w.EyeDropper === "function" ? w.EyeDropper : null
}

export function Swatch({
  colour,
  on,
  onPick,
  label,
}: {
  colour: string
  on?: boolean
  onPick: (c: string) => void
  label?: string
}) {
  return (
    <button
      type="button"
      aria-label={label ?? colour}
      aria-pressed={on}
      onClick={() => onPick(colour)}
      className={cn(
        "size-9 rounded-full border border-control-line outline-none focus-visible:shadow-focus",
        on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
      )}
      style={{ background: colour }}
    />
  )
}

/**
 * `onChange` fires while dragging with `final` false, and once more with
 * `final` true when the drag ends, so the caller can keep one undo step.
 */
export function ColourPicker({
  value,
  onChange,
  documentColours,
}: {
  value: string
  onChange: (hex: string, final: boolean) => void
  documentColours: string[]
}) {
  const current = normalizeHex(value) ?? "#000000"
  // Hue is kept separately so it doesn't jump to red when the colour turns grey.
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(current))
  const [seen, setSeen] = useState(current)
  if (current !== seen) {
    setSeen(current)
    const next = hexToHsv(current)
    setHsv(next.s === 0 ? { ...next, h: hsv.h } : next)
  }
  const [mine, setMine] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const Dropper = eyeDropper()
  const canPick = !!Dropper || canSampleSlide()

  const set = (next: Hsv, final: boolean) => {
    setHsv(next)
    const hex = hsvToHex(next)
    setSeen(hex)
    onChange(hex, final)
  }
  const pick = (c: string) => onChange(c, true)

  return (
    <div>
      <Section
        title="Document colours"
        action={
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Add this colour to document colours"
            onClick={() => setMine((m) => (m.includes(current) ? m : [...m, current]))}
          >
            <PlusIcon />
          </Button>
        }
      >
        <div className="flex flex-wrap gap-2">
          {[...new Set([...mine, ...documentColours])].map((c) => (
            <Swatch key={c} colour={c} on={c === current} onPick={pick} />
          ))}
        </div>
      </Section>
      <Section title="Default colours">
        <div className="grid grid-cols-6 gap-2">
          {DEFAULT_SWATCHES.map((c) => (
            <Swatch key={c} colour={c} on={c === current} onPick={pick} />
          ))}
        </div>
      </Section>
      <Section title="Custom colour">
        <SvSquare hsv={hsv} onChange={set} />
        <HueStrip hsv={hsv} onChange={set} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span
            className="size-9 shrink-0 rounded-full border border-control-line"
            style={{ background: current }}
            aria-hidden
          />
          <HexField value={current} onCommit={pick} />
          {canPick && (
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={picking}
              onClick={() => {
                if (!Dropper) return setPicking(true)
                void new Dropper()
                  .open()
                  .then((r) => {
                    const hex = normalizeHex(r.sRGBHex)
                    if (hex) pick(hex)
                  })
                  .catch(() => {})
              }}
            >
              <PipetteIcon />
              Pick from slide
            </Button>
          )}
          {picking && <DropperOverlay onPick={pick} onDone={() => setPicking(false)} />}
        </div>
      </Section>
    </div>
  )
}

function HexField({ value, onCommit }: { value: string; onCommit: (hex: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  const valid = normalizeHex(draft)
  // What Enter sent, so the blur that follows does not send it again.
  const sent = useRef<string | null>(null)
  return (
    <label className="flex min-w-32 flex-1 items-center gap-2 rounded-full bg-control px-3">
      <span className="text-compact text-text-3">Hex</span>
      <input
        value={draft.toUpperCase()}
        aria-label="Hex colour"
        aria-invalid={!valid}
        spellCheck={false}
        onChange={(e) => {
          sent.current = null
          setDraft(e.target.value)
        }}
        onBlur={() => {
          // Leaving the field sends only a colour typed there.
          if (!valid) setDraft(value)
          else if (valid !== sent.current && valid !== normalizeHex(value)) onCommit(valid)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter" && valid) {
            sent.current = valid
            onCommit(valid)
          }
        }}
        className="h-9 min-w-0 flex-1 bg-transparent font-mono text-[14px] text-text outline-none"
      />
    </label>
  )
}

/** Drag on a 2D control. Writes go through `onMove`, the last one is final. */
function useDrag2d(onMove: (fx: number, fy: number, final: boolean) => void) {
  const ref = useRef<HTMLDivElement>(null)
  const at = (e: ReactPointerEvent, final: boolean) => {
    const r = ref.current!.getBoundingClientRect()
    const fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    const fy = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    onMove(fx, fy, final)
  }
  return {
    ref,
    onPointerDown: (e: ReactPointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      at(e, false)
    },
    onPointerMove: (e: ReactPointerEvent) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e, false)
    },
    onPointerUp: (e: ReactPointerEvent) => at(e, true),
  }
}

function SvSquare({ hsv, onChange }: { hsv: Hsv; onChange: (h: Hsv, final: boolean) => void }) {
  const drag = useDrag2d((fx, fy, final) => onChange({ ...hsv, s: fx, v: 1 - fy }, final))
  const step = (ds: number, dv: number) =>
    onChange(
      { ...hsv, s: Math.min(1, Math.max(0, hsv.s + ds)), v: Math.min(1, Math.max(0, hsv.v + dv)) },
      true,
    )
  return (
    <div
      {...drag}
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuetext={`Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
      aria-valuenow={Math.round(hsv.s * 100)}
      onKeyDown={(e) => {
        const d = e.shiftKey ? 0.1 : 0.02
        const map: Record<string, [number, number]> = {
          ArrowLeft: [-d, 0],
          ArrowRight: [d, 0],
          ArrowUp: [0, d],
          ArrowDown: [0, -d],
        }
        const m = map[e.key]
        if (!m) return
        e.preventDefault()
        e.stopPropagation()
        step(m[0], m[1])
      }}
      className="relative h-40 w-full cursor-crosshair touch-none rounded-md outline-none focus-visible:shadow-focus"
      style={{
        background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_#0006]"
        style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
      />
    </div>
  )
}

function HueStrip({ hsv, onChange }: { hsv: Hsv; onChange: (h: Hsv, final: boolean) => void }) {
  const drag = useDrag2d((fx, _fy, final) =>
    onChange({ ...hsv, h: Math.min(359.9, fx * 360) }, final),
  )
  return (
    <div
      {...drag}
      role="slider"
      tabIndex={0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hsv.h)}
      onKeyDown={(e) => {
        const d =
          e.key === "ArrowRight" || e.key === "ArrowUp"
            ? 1
            : e.key === "ArrowLeft" || e.key === "ArrowDown"
              ? -1
              : 0
        if (!d) return
        e.preventDefault()
        e.stopPropagation()
        onChange({ ...hsv, h: (hsv.h + d * (e.shiftKey ? 15 : 3) + 360) % 360 }, true)
      }}
      className="relative mt-3 h-4 w-full cursor-pointer touch-none rounded-full outline-none focus-visible:shadow-focus"
      style={{
        background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_#0006]"
        style={{ left: `${(hsv.h / 360) * 100}%`, background: `hsl(${hsv.h} 100% 50%)` }}
      />
    </div>
  )
}
