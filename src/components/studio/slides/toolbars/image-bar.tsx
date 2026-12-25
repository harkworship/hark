/** The toolbars for a picture and for cropping it. */
import type { ImageElement } from "@/types/presentation"
import type { MenuSpec } from "../../shell"
import {
  FlipHorizontal2Icon,
  FlipVertical2Icon,
  CropIcon,
  BlendIcon,
  SlidersHorizontalIcon,
  FrameIcon,
  ChevronDownIcon,
  RotateCcwIcon,
  XIcon,
  CheckIcon,
} from "lucide-react"
import { flipPatch } from "@/lib/element-look"
import { FloatingBar, ToolButton, StudioMenu, BarDivider } from "../../shell"
import { act, refocusIfLost } from "../actions"
import { studioUi, useStudioUi } from "../studio-ui"
import { CROP_RATIOS, fitRatio, clampRect } from "../../crop"
import { Button } from "@/components/ui/button"
import { NumberField } from "../../fields"
import { ps } from "./panels-behind"
import { ICON_WHEN_NARROW, Words, PanelButton, Tail } from "./parts"

// Photo

export function ImageBar({ el }: { el: ImageElement }) {
  const flips: MenuSpec = [
    {
      label: "Flip horizontal",
      icon: FlipHorizontal2Icon,
      checked: !!el.flipX,
      onSelect: () => ps().updateElement(el.id, flipPatch(el, "x")),
    },
    {
      label: "Flip vertical",
      icon: FlipVertical2Icon,
      checked: !!el.flipY,
      onSelect: () => ps().updateElement(el.id, flipPatch(el, "y")),
    },
  ]
  return (
    <FloatingBar label="Photo tools">
      <ToolButton
        label="Crop"
        tip="Crop  Enter"
        icon={CropIcon}
        className={ICON_WHEN_NARROW}
        onClick={() => act.startCrop()}
      >
        <Words>Crop</Words>
      </ToolButton>
      <PanelButton panel="filters" label="Filters" icon={BlendIcon} className={ICON_WHEN_NARROW}>
        <Words>Filters</Words>
      </PanelButton>
      <PanelButton
        panel="adjust"
        label="Adjust"
        icon={SlidersHorizontalIcon}
        className={ICON_WHEN_NARROW}
      >
        <Words>Adjust</Words>
      </PanelButton>
      <PanelButton panel="frame" label="Frame" icon={FrameIcon} className={ICON_WHEN_NARROW}>
        <Words>Frame</Words>
      </PanelButton>
      <StudioMenu
        spec={flips}
        onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
        trigger={
          <ToolButton label="Flip" icon={FlipHorizontal2Icon} className={ICON_WHEN_NARROW}>
            <Words>Flip</Words>
          </ToolButton>
        }
      />
      <Tail />
    </FloatingBar>
  )
}

export function CropBar() {
  const crop = useStudioUi((s) => s.crop)
  if (!crop) return null
  const setRatio = (id: (typeof CROP_RATIOS)[number]["id"]) => {
    const value = CROP_RATIOS.find((r) => r.id === id)?.value ?? null
    studioUi.set({
      crop: { ...crop, ratio: id, rect: value ? fitRatio(crop.rect, value, crop.full) : crop.rect },
    })
  }
  // Typed sizes keep the picked shape and stay inside the photo.
  const setSize = (key: "w" | "h", v: number) => {
    const ratio = CROP_RATIOS.find((r) => r.id === crop.ratio)?.value ?? null
    let { w, h } = crop.rect
    if (key === "w") w = v
    else h = v
    if (ratio && key === "w") h = w / ratio
    else if (ratio) w = h * ratio
    const rect = clampRect({ ...crop.rect, w, h }, crop.full)
    studioUi.set({ crop: { ...crop, rect: ratio ? fitRatio(rect, ratio, crop.full) : rect } })
  }
  const shape = CROP_RATIOS.find((r) => r.id === crop.ratio) ?? CROP_RATIOS[0]!
  const shapes: MenuSpec = CROP_RATIOS.map((r) => ({
    label: r.label,
    checked: crop.ratio === r.id,
    onSelect: () => setRatio(r.id),
  }))
  // On a stage under 1200px the shapes move into a menu and Reset keeps only
  // its icon. Under 760px, as at 1024 wide with the drawer open, the size
  // boxes go too, and the handles still size the crop. Cancel and Apply
  // always show.
  return (
    <FloatingBar label="Crop tools">
      <span className="hidden px-3 text-[14px] font-medium text-text-2 @min-[1200px]/stage:inline">
        Crop
      </span>
      <span data-crop-shapes className="hidden items-center gap-0.5 @min-[1200px]/stage:flex">
        {CROP_RATIOS.map((r) => (
          <ToolButton
            key={r.id}
            label={r.label}
            tip={`Shape: ${r.label}`}
            pressed={crop.ratio === r.id}
            onClick={() => setRatio(r.id)}
          >
            {r.label}
          </ToolButton>
        ))}
      </span>
      <StudioMenu
        spec={shapes}
        onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
        trigger={
          <ToolButton
            label={`Shape: ${shape.label}`}
            data-crop-shape-menu
            className="@min-[1200px]/stage:hidden"
          >
            {shape.label}
            <ChevronDownIcon className="size-4" aria-hidden />
          </ToolButton>
        }
      />
      <BarDivider />
      <span data-crop-size className="hidden items-center @min-[760px]/stage:flex">
        <CropSize label="W" value={crop.rect.w} onCommit={(v) => setSize("w", v)} />
        <span aria-hidden className="px-0.5 text-compact text-text-3">
          ×
        </span>
        <CropSize label="H" value={crop.rect.h} onCommit={(v) => setSize("h", v)} />
        <BarDivider />
      </span>
      <Button
        variant="outline"
        size="sm"
        aria-label="Reset"
        className="shrink-0 @max-[1200px]/stage:px-2"
        onClick={() => studioUi.set({ crop: { ...crop, rect: { ...crop.full, x: 0, y: 0 } } })}
      >
        <RotateCcwIcon />
        <Words>Reset</Words>
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="ml-1 shrink-0"
        onClick={() => {
          act.cancelCrop()
          refocusIfLost()
        }}
      >
        <XIcon />
        Cancel
      </Button>
      {/* The crop bar goes with the crop, so focus returns to the canvas. */}
      <Button
        size="sm"
        className="ml-1 shrink-0"
        onClick={() => {
          act.applyCrop()
          refocusIfLost()
        }}
      >
        <CheckIcon />
        Apply crop
      </Button>
    </FloatingBar>
  )
}

/** A small number box for the crop size, in slide pixels. */
function CropSize({
  label,
  value,
  onCommit,
}: {
  label: string
  value: number
  onCommit: (v: number) => void
}) {
  return (
    <NumberField
      label={label}
      value={value}
      min={16}
      onCommit={onCommit}
      className="h-9 w-[92px] bg-control-hover px-2.5"
    />
  )
}
