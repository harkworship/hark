import type { BroadcastTheme } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { FloatingBar, StudioPopover, ToolButton } from "../../shell"
import { SliderRow } from "../../fields"
import { colourEdit, edit, step } from "../actions"
import { menuOpen } from "../drawers/menu"
import { ColourButton, LayerMenu } from "./parts"

export function ShadeBar() {
  const box = useBroadcastStore((s) => s.draftTheme?.textBox)
  if (!box) return null
  const set = (patch: Partial<BroadcastTheme["textBox"]>, record = true) =>
    edit((t) => ({ ...t, textBox: { ...t.textBox, ...patch } }), record)
  return (
    <FloatingBar label="Shade tools">
      <ToolButton
        label="Shade"
        pressed={box.enabled}
        onClick={() => set({ enabled: !box.enabled })}
      >
        {box.enabled ? "Shade on" : "Shade off"}
      </ToolButton>
      <ColourButton
        label="Shade colour"
        value={box.color}
        onChange={colourEdit((color) => set({ color }, false))}
      />
      <StudioPopover
        label="Shade strength"
        onOpenChange={menuOpen}
        trigger={
          <ToolButton label="Strength">Strength {Math.round(box.opacity * 100)}%</ToolButton>
        }
      >
        <SliderRow
          label="Strength"
          value={Math.round(box.opacity * 100)}
          min={0}
          max={100}
          unit="%"
          onStart={step}
          onChange={(v) => set({ opacity: v / 100, enabled: true }, false)}
        />
        <SliderRow
          label="Corners"
          value={box.borderRadius}
          min={0}
          max={80}
          unit=" px"
          onStart={step}
          onChange={(borderRadius) => set({ borderRadius }, false)}
        />
      </StudioPopover>
      <LayerMenu layer="shade" />
    </FloatingBar>
  )
}
