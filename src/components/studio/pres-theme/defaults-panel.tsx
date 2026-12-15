/**
 * The side panel for a theme's default styles: what a new text box or shape
 * starts with in any deck that uses the theme. Reached from the toolbar when
 * nothing is selected.
 */
import { useState } from "react"
import { AlignCenterIcon, AlignJustifyIcon, AlignLeftIcon, AlignRightIcon } from "lucide-react"
import { usePresentationStore } from "@/stores/presentation-store"
import type { ShapeElement, TextElement } from "@/types/presentation"
import { cn } from "@/lib/utils"
import { Chip, Helper, Section } from "../shell"
import { NumberField } from "../fields"
import { ColourPicker } from "../colour-picker"
import { documentColours } from "../colour"
import { FontPicker } from "../slides/toolbars"
import { useOneStep } from "../slides/hooks"
import { BODY_START, SHAPE_START } from "../slides/templates"

const ps = () => usePresentationStore.getState()

const WEIGHTS = [300, 400, 500, 600, 700, 800, 900]
const ALIGNS = [
  { v: "left", label: "Align left", Icon: AlignLeftIcon },
  { v: "center", label: "Align centre", Icon: AlignCenterIcon },
  { v: "right", label: "Align right", Icon: AlignRightIcon },
  { v: "justify", label: "Justify", Icon: AlignJustifyIcon },
] as const

/** A colour row: the colour as a swatch, and the full picker once it is open. */
function ColourRow({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (hex: string, history: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const step = useOneStep()
  const master = usePresentationStore((s) => s.draft?.master)
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 w-full items-center gap-3 rounded-full bg-control px-3 text-left text-[14px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
      >
        <span
          aria-hidden
          className="size-5 shrink-0 rounded-full border border-control-line"
          style={{ background: value }}
        />
        <span className="flex-1">{label}</span>
        <span className="text-compact text-text-3 tabular-nums">{value}</span>
      </button>
      {open && (
        <div className="mt-2">
          <ColourPicker
            value={value}
            onChange={(hex, final) => {
              const history = step(final)
              if (history !== null) onChange(hex, history)
            }}
            documentColours={documentColours([
              master?.background.color,
              master?.textDefaults.color,
              master?.shapeDefaults.fill,
              master?.shapeDefaults.stroke,
            ])}
          />
        </div>
      )}
    </div>
  )
}

export function DefaultsPanel() {
  const master = usePresentationStore((s) => s.draft?.master)
  if (!master) return null
  const td = master.textDefaults
  const sd = master.shapeDefaults
  const setText = (patch: Partial<TextElement>) => ps().updateMasterTextDefaults(patch)
  const setShape = (patch: Partial<ShapeElement>) => ps().updateMasterShapeDefaults(patch)
  const font = td.fontFamily ?? BODY_START.fontFamily
  const align = td.align ?? BODY_START.align
  const weight = td.fontWeight ?? BODY_START.fontWeight

  return (
    <>
      <Section title="Text">
        <FontPicker block value={font} onPick={(fontFamily) => setText({ fontFamily })} />
        <NumberField
          className="mt-3"
          label="Size"
          value={td.fontSize ?? BODY_START.fontSize}
          min={8}
          max={400}
          onCommit={(fontSize) => setText({ fontSize })}
        />
        <p className="mt-3 mb-2 text-compact text-text-3">Weight</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Weight">
          {WEIGHTS.map((w) => (
            <Chip key={w} on={weight === w} onClick={() => setText({ fontWeight: w })}>
              {w}
            </Chip>
          ))}
        </div>
        <ColourRow
          label="Text colour"
          value={td.color ?? BODY_START.color}
          onChange={(color, history) => ps().updateMasterTextDefaults({ color }, history)}
        />
        <p className="mt-3 mb-2 text-compact text-text-3">Align</p>
        <div className="flex gap-2" role="group" aria-label="Align">
          {ALIGNS.map(({ v, label, Icon }) => (
            <Chip
              key={v}
              on={align === v}
              aria-label={label}
              onClick={() => setText({ align: v })}
              className={cn("flex w-12 items-center justify-center px-0")}
            >
              <Icon className="size-4" aria-hidden />
            </Chip>
          ))}
        </div>
        <Helper>
          New text boxes start with the font, colour and alignment. Body text also starts with the
          size and weight. Headings and the other text styles keep their own size and weight.
        </Helper>
      </Section>
      <Section title="Shapes">
        <ColourRow
          label="Fill"
          value={sd.fill ?? SHAPE_START.fill}
          onChange={(fill, history) => ps().updateMasterShapeDefaults({ fill }, history)}
        />
        <ColourRow
          label="Stroke"
          value={sd.stroke ?? SHAPE_START.stroke}
          onChange={(stroke, history) => ps().updateMasterShapeDefaults({ stroke }, history)}
        />
        <NumberField
          className="mt-3"
          label="Stroke width"
          value={sd.strokeWidth ?? SHAPE_START.strokeWidth}
          min={0}
          max={100}
          onCommit={(strokeWidth) => setShape({ strokeWidth })}
        />
        <NumberField
          className="mt-3"
          label="Corner radius"
          value={sd.radius ?? SHAPE_START.radius}
          min={0}
          max={500}
          onCommit={(radius) => setShape({ radius })}
        />
        <Helper>
          New shapes start with these. A shape that sets its own, like the rounded square's corners,
          keeps it.
        </Helper>
      </Section>
    </>
  )
}
