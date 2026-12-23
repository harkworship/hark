import { FlipHorizontal2Icon, MoveIcon, RefreshCwIcon } from "lucide-react"
import type { BroadcastTheme } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { FloatingBar, StudioMenu, StudioPopover, ToolButton } from "../../shell"
import { SliderRow } from "../../fields"
import {
  draft,
  edit,
  logoOf,
  pickLogo,
  removeOverlay,
  step,
  updateOverlay,
  withLogo,
} from "../actions"
import { menuOpen } from "../drawers/menu"
import { LayerMenu } from "./parts"

const CORNERS: {
  label: string
  at: (t: BroadcastTheme, w: number, h: number) => [number, number]
}[] = [
  { label: "Top left", at: () => [64, 64] },
  { label: "Top right", at: (t, w) => [t.resolution.width - w - 64, 64] },
  { label: "Bottom left", at: (t, _w, h) => [64, t.resolution.height - h - 64] },
  {
    label: "Bottom right",
    at: (t, w, h) => [t.resolution.width - w - 64, t.resolution.height - h - 64],
  },
]

/** The logo's size slider. Only mounted while its popover is open. */
function LogoSize({ id }: { id: string }) {
  const w = useBroadcastStore((s) => logoOf(s.draftTheme)?.w)
  if (w === undefined) return null
  return (
    <SliderRow
      label="Size"
      value={w}
      min={60}
      max={600}
      unit=" px"
      onStart={step}
      onChange={(next) => {
        const logo = logoOf(draft())
        if (!logo) return
        const h = Math.round((logo.h / logo.w) * next)
        updateOverlay(id, { w: Math.round(next), h }, false)
      }}
    />
  )
}

export function LogoBar() {
  // Only the fields shown: a drag moves or resizes the logo without changing these.
  const id = useBroadcastStore((s) => logoOf(s.draftTheme)?.id)
  const opacity = useBroadcastStore((s) => logoOf(s.draftTheme)?.opacity ?? 1)
  const flip = useBroadcastStore((s) => !!logoOf(s.draftTheme)?.flip)
  if (!id) return null
  const seeThrough = Math.round((1 - opacity) * 100)
  return (
    <FloatingBar label="Logo tools">
      <ToolButton
        label="Replace logo"
        icon={RefreshCwIcon}
        onClick={async () => {
          const src = await pickLogo()
          if (src) edit((t) => withLogo(t, src))
        }}
      >
        Replace
      </ToolButton>
      <StudioPopover
        label="See-through"
        onOpenChange={menuOpen}
        trigger={
          <ToolButton label={`See-through ${seeThrough}%`}>See-through {seeThrough}%</ToolButton>
        }
      >
        <SliderRow
          label="See-through"
          value={seeThrough}
          min={0}
          max={90}
          unit="%"
          onStart={step}
          onChange={(v) => updateOverlay(id, { opacity: 1 - v / 100 }, false)}
        />
        <LogoSize id={id} />
      </StudioPopover>
      <ToolButton
        label="Flip"
        icon={FlipHorizontal2Icon}
        pressed={flip}
        onClick={() => updateOverlay(id, { flip: !flip })}
      >
        Flip
      </ToolButton>
      <StudioMenu
        onOpenChange={menuOpen}
        trigger={<ToolButton label="Position" icon={MoveIcon} />}
        spec={() => {
          const t = draft()
          const logo = logoOf(t)
          if (!t || !logo) return []
          return CORNERS.map((c) => ({
            label: c.label,
            onSelect: () => {
              const [x, y] = c.at(t, logo.w, logo.h)
              updateOverlay(id, { x, y })
            },
          }))
        }}
      />
      <LayerMenu
        layer={id}
        extra={[{ label: "Remove logo", hint: "Del", onSelect: () => removeOverlay(id) }]}
      />
    </FloatingBar>
  )
}
