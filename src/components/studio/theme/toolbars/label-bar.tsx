import { BoldIcon, MoveIcon } from "lucide-react"
import { useRef } from "react"
import { useBroadcastStore } from "@/stores"
import { BarDivider, FloatingBar, StudioMenu, ToolButton } from "../../shell"
import { Stepper } from "../../fields"
import { themeUi } from "../studio-ui"
import { colourEdit, draft, removeLabel, setLabel, step } from "../actions"
import { menuOpen } from "../drawers/menu"
import { ColourButton, LayerMenu } from "./parts"

export function LabelBar() {
  // Only the fields shown: a drag moves the label without changing these.
  const text = useBroadcastStore((s) => s.draftTheme?.label?.text)
  const fontSize = useBroadcastStore((s) => s.draftTheme?.label?.fontSize ?? 0)
  const color = useBroadcastStore((s) => s.draftTheme?.label?.color ?? "")
  const bold = useBroadcastStore((s) => (s.draftTheme?.label?.fontWeight ?? 0) >= 600)
  // The draft, undo steps and saved draft the last keystroke left.
  const typed = useRef<{ draft: unknown; past: unknown; saved: unknown }>({
    draft: null,
    past: null,
    saved: null,
  })
  if (text === undefined) return null
  return (
    <FloatingBar label="Label tools">
      <input
        aria-label="Label text"
        value={text}
        maxLength={120}
        // One undo step for a run of typing, taken on its first change, so a
        // click into the box keeps Redo. Any other edit, undo or redo since
        // the last keystroke starts a new run. Undo can put back the very
        // draft a keystroke left, so the steps are compared too: every step,
        // undo and redo makes a new list. A save ends the run as well, though
        // saving your own theme keeps the same draft and steps.
        onChange={(e) => {
          const last = typed.current
          if (
            useBroadcastStore.getState().draftTheme !== last.draft ||
            themeUi.get().past !== last.past ||
            themeUi.get().savedDraft !== last.saved
          )
            step()
          setLabel({ text: e.target.value }, false)
          typed.current = {
            draft: useBroadcastStore.getState().draftTheme,
            past: themeUi.get().past,
            saved: themeUi.get().savedDraft,
          }
        }}
        className="h-10 w-32 rounded-full border border-control-line bg-inset px-4 text-[14px] text-text outline-none focus-visible:shadow-focus @min-[1200px]/stage:w-48"
      />
      <Stepper
        label="Label size"
        value={fontSize}
        step={2}
        min={12}
        max={160}
        onChange={(fontSize) => setLabel({ fontSize })}
      />
      <span className="hidden px-1 text-compact text-text-3 @min-[1200px]/stage:inline" aria-hidden>
        pt
      </span>
      <BarDivider />
      <ColourButton
        label="Label colour"
        value={color}
        onChange={colourEdit((color) => setLabel({ color }, false))}
      />
      <ToolButton
        label="Bold"
        icon={BoldIcon}
        pressed={bold}
        onClick={() => setLabel({ fontWeight: bold ? 400 : 600 })}
      />
      <StudioMenu
        onOpenChange={menuOpen}
        trigger={<ToolButton label="Position" icon={MoveIcon} />}
        spec={() => {
          const t = draft()
          if (!t) return []
          const inset = (n: number) => Math.round(n * 0.05) + 16
          return [
            {
              label: "Top left",
              onSelect: () =>
                setLabel({ x: inset(t.resolution.width), y: inset(t.resolution.height) }),
            },
            {
              label: "Bottom left",
              onSelect: () =>
                setLabel({
                  x: inset(t.resolution.width),
                  y:
                    t.resolution.height -
                    inset(t.resolution.height) -
                    Math.round((t.label?.fontSize ?? fontSize) * 1.25),
                }),
            },
          ]
        }}
      />
      <LayerMenu
        layer="label"
        extra={[{ label: "Remove label", hint: "Del", onSelect: removeLabel }]}
      />
    </FloatingBar>
  )
}
