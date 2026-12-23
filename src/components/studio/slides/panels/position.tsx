import { useState } from "react"
import {
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  BringToFrontIcon,
  LinkIcon,
  SendToBackIcon,
  UnlinkIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import type { SlideElement } from "@/types/presentation"
import { Section } from "../../shell"
import { NumberField, SliderRow, SwitchRow } from "../../fields"
import { normalizeDeg } from "../../geometry"
import { act, patchSelected } from "../actions"
import { alignItems } from "../menus"
import { ps, sliderStart } from "../toolbars/panels-behind"

export function PositionPanel({ sel }: { sel: SlideElement[] }) {
  const one = sel.length === 1 ? sel[0] : null
  const locked = sel.every((e) => e.locked)
  const [keepRatio, setKeepRatio] = useState(true)
  const opacity = sel[0]!.opacity

  const setBox = (key: "x" | "y" | "w" | "h", v: number) => {
    if (!one) return
    const patch: Partial<SlideElement> = { [key]: v }
    if (keepRatio && (key === "w" || key === "h") && one.w > 0 && one.h > 0) {
      if (key === "w") patch.h = Math.max(1, Math.round((v * one.h) / one.w))
      else patch.w = Math.max(1, Math.round((v * one.w) / one.h))
    }
    ps().updateElement(one.id, patch)
  }

  return (
    <>
      <Section title="Arrange">
        <div className="grid grid-cols-2 gap-2">
          <PanelPill icon={BringToFrontIcon} onClick={() => act.stack("forward")}>
            Bring forward
          </PanelPill>
          <PanelPill icon={SendToBackIcon} onClick={() => act.stack("backward")}>
            Send backward
          </PanelPill>
          <PanelPill icon={ArrowUpToLineIcon} onClick={() => act.stack("front")}>
            To front
          </PanelPill>
          <PanelPill icon={ArrowDownToLineIcon} onClick={() => act.stack("back")}>
            To back
          </PanelPill>
        </div>
      </Section>
      <Section title="Align to slide">
        <div className="grid grid-cols-3 gap-2">
          {alignItems(true).map((a) => (
            <PanelPill key={a.label} icon={a.icon} disabled={locked} onClick={a.onSelect}>
              {a.label}
            </PanelPill>
          ))}
        </div>
      </Section>
      {one && (
        <Section
          title="Size and place"
          action={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-pressed={keepRatio}
              aria-label={keepRatio ? "Keep shape: on" : "Keep shape: off"}
              onClick={() => setKeepRatio(!keepRatio)}
              className="focus-visible:shadow-focus"
            >
              {keepRatio ? <LinkIcon /> : <UnlinkIcon />}
            </Button>
          }
        >
          <div className="grid grid-cols-2 gap-2">
            {(["x", "y", "w", "h"] as const).map((k) => (
              <NumberField
                key={k}
                label={k.toUpperCase()}
                value={one[k]}
                min={k === "w" || k === "h" ? 1 : undefined}
                disabled={locked}
                onCommit={(v) => setBox(k, v)}
              />
            ))}
          </div>
          <NumberField
            className="mt-2"
            label="Rotate"
            unit="°"
            value={one.rotation}
            disabled={locked}
            onCommit={(v) => ps().updateElement(one.id, { rotation: normalizeDeg(v) })}
          />
        </Section>
      )}
      <SliderRow
        label="Transparency"
        unit="%"
        value={Math.round((1 - opacity) * 100)}
        min={0}
        max={100}
        disabled={locked}
        onStart={sliderStart}
        onChange={(t) => patchSelected(() => ({ opacity: Math.round(100 - t) / 100 }), false)}
      />
      <SwitchRow
        label="Lock"
        checked={locked}
        onChange={() => act.lock()}
        helper="Locked items can't be moved or resized by accident."
      />
    </>
  )
}

/** The outlined pill the Position panel uses for its one-click actions. */
function PanelPill({
  icon: Icon,
  children,
  ...props
}: { icon?: LucideIcon; children: React.ReactNode } & React.ComponentProps<"button">) {
  return (
    <Button
      variant="outline"
      className="h-9 w-full justify-start gap-2 px-3 text-compact has-[>svg:first-child]:pl-3"
      {...props}
    >
      {Icon && <Icon className="size-5" aria-hidden />}
      {children}
    </Button>
  )
}
