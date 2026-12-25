/** The photo looks: filters, adjustments and frames. */
import { mediaUrl } from "@/lib/media-ref"
import { Button } from "@/components/ui/button"
import type { ImageElement, SlideElement } from "@/types/presentation"
import { DEFAULT_ADJUST, FILTER_NAMES, filterCss, frameRadius } from "@/lib/element-look"
import { Helper, Section } from "../../shell"
import { SliderRow, Tile } from "../../fields"
import { patchSelected } from "../actions"
import { ps, sliderStart } from "../toolbars/panels-behind"

const onImage =
  (fn: (e: ImageElement) => Partial<ImageElement>) =>
  (e: SlideElement): Partial<SlideElement> | null =>
    e.type === "image" ? fn(e) : null

function Thumb({ el, filter, radius }: { el: ImageElement; filter?: string; radius?: string }) {
  return (
    <img
      src={mediaUrl(el.src)}
      alt=""
      draggable={false}
      className="size-full object-cover"
      style={{ filter: filter || undefined, borderRadius: radius }}
    />
  )
}

export function FiltersPanel({ el }: { el: ImageElement }) {
  const f = el.filter ?? { type: "none" as const, strength: 100 }
  const adjust = el.adjust ?? DEFAULT_ADJUST
  return (
    <>
      <Section
        title="Looks"
        action={
          <Button
            variant="ghost"
            size="xs"
            onClick={() => ps().updateElement(el.id, { filter: null })}
            disabled={f.type === "none"}
          >
            Reset
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-3">
          {FILTER_NAMES.map((n) => (
            <Tile
              key={n.id}
              label={n.label}
              on={f.type === n.id}
              onClick={() =>
                patchSelected(
                  onImage((e) => ({
                    filter:
                      n.id === "none" ? null : { type: n.id, strength: e.filter?.strength ?? 100 },
                  })),
                )
              }
            >
              <Thumb el={el} filter={filterCss(n.id, 100)} />
            </Tile>
          ))}
        </div>
      </Section>
      {f.type !== "none" && (
        <SliderRow
          label="Strength"
          value={f.strength}
          min={0}
          max={100}
          onStart={sliderStart}
          onChange={(strength) =>
            patchSelected(
              onImage((e) => (e.filter ? { filter: { ...e.filter, strength } } : {})),
              false,
            )
          }
        />
      )}
      <Helper>Changes this photo only.</Helper>
      <Section title="Quick fixes">
        <AdjustSlider label="Brightness" k="brightness" adjust={adjust} min={-100} />
        <AdjustSlider label="Contrast" k="contrast" adjust={adjust} min={-100} />
      </Section>
    </>
  )
}

function AdjustSlider({
  label,
  k,
  adjust,
  min,
}: {
  label: string
  k: keyof typeof DEFAULT_ADJUST
  adjust: typeof DEFAULT_ADJUST
  min: number
}) {
  return (
    <SliderRow
      label={label}
      value={adjust[k]}
      min={min}
      max={100}
      centre={min < 0 ? 0 : undefined}
      onStart={sliderStart}
      onChange={(v) =>
        patchSelected(
          onImage((e) => ({ adjust: { ...(e.adjust ?? DEFAULT_ADJUST), [k]: v } })),
          false,
        )
      }
    />
  )
}

export function AdjustPanel({ el }: { el: ImageElement }) {
  const adjust = el.adjust ?? DEFAULT_ADJUST
  const changed = Object.values(adjust).some((v) => v !== 0)
  return (
    <Section
      title="Light and focus"
      action={
        <Button
          variant="ghost"
          size="xs"
          disabled={!changed}
          onClick={() => patchSelected(onImage(() => ({ adjust: null })))}
        >
          Reset
        </Button>
      }
    >
      <AdjustSlider label="Brightness" k="brightness" adjust={adjust} min={-100} />
      <AdjustSlider label="Contrast" k="contrast" adjust={adjust} min={-100} />
      <AdjustSlider label="Blur" k="blur" adjust={adjust} min={0} />
      <AdjustSlider label="Vignette" k="vignette" adjust={adjust} min={0} />
      <Helper>Changes this photo only.</Helper>
    </Section>
  )
}

const FRAMES: { id: NonNullable<ImageElement["frame"]>; label: string }[] = [
  { id: "none", label: "None" },
  { id: "circle", label: "Circle" },
  { id: "rounded", label: "Rounded" },
  { id: "arch", label: "Arch" },
]

export function FramePanel({ el }: { el: ImageElement }) {
  const cur = el.frame ?? "none"
  return (
    <Section title="Shape">
      <div className="grid grid-cols-2 gap-3">
        {FRAMES.map((f) => (
          <Tile
            key={f.id}
            label={f.label}
            on={cur === f.id}
            onClick={() => patchSelected(onImage(() => ({ frame: f.id })))}
          >
            <span
              className="block size-[78%] overflow-hidden"
              style={{ borderRadius: frameRadius(f.id) }}
            >
              <Thumb el={el} />
            </span>
          </Tile>
        ))}
      </div>
      <Helper>
        A circle on a wide photo becomes an oval. Crop it square first for a true circle.
      </Helper>
    </Section>
  )
}
