/** The toolbar for a text box. */
import type { TextElement, SlideElement } from "@/types/presentation"
import type { LucideIcon } from "lucide-react"
import {
  AlignLeftIcon,
  AlignCenterIcon,
  AlignRightIcon,
  AlignJustifyIcon,
  BoldIcon,
  ItalicIcon,
  UnderlineIcon,
} from "lucide-react"
import { liveText, patchSelected } from "../actions"
import { KEY } from "../../keys"
import { useStudioUi, studioUi } from "../studio-ui"
import { FloatingBar, BarDivider, ToolButton, StudioPopover, Chip } from "../../shell"
import { Stepper, SliderRow } from "../../fields"
import { FontPicker } from "./font-picker"
import { ICON_WHEN_NARROW, Words, Tail } from "./parts"
import { EFFECTS, sliderStart } from "./panels-behind"

// Text

const ALIGN: { id: TextElement["align"]; icon: LucideIcon; label: string }[] = [
  { id: "left", icon: AlignLeftIcon, label: "Align left" },
  { id: "center", icon: AlignCenterIcon, label: "Align centre" },
  { id: "right", icon: AlignRightIcon, label: "Align right" },
  { id: "justify", icon: AlignJustifyIcon, label: "Justify" },
]

const LISTS: { id: NonNullable<TextElement["list"]>; label: string }[] = [
  { id: "none", label: "No list" },
  { id: "bullet", label: "Bullets" },
  { id: "number", label: "Numbers" },
]

const textOnly =
  (fn: (e: TextElement) => Partial<TextElement>) =>
  (e: SlideElement): Partial<SlideElement> | null =>
    e.type === "text" ? fn(e) : null

/** Bold, italic or underline. Inside a text box they style the typed selection. */
function toggleInline(kind: "bold" | "italic" | "underline", el: TextElement) {
  if (liveText.current) {
    liveText.current.exec(kind)
    return
  }
  if (kind === "bold")
    patchSelected(textOnly(() => ({ fontWeight: el.fontWeight >= 600 ? 400 : 700 })))
  else if (kind === "italic") patchSelected(textOnly(() => ({ italic: !el.italic })))
  else patchSelected(textOnly(() => ({ underline: !el.underline })))
}

export function TextBar({ el, editing }: { el: TextElement; editing: boolean }) {
  const inline = useStudioUi((s) => s.inline)
  const on =
    editing && inline
      ? inline
      : { bold: el.fontWeight >= 600, italic: !!el.italic, underline: !!el.underline }

  const setFont = (fontFamily: string) => {
    // A font picked from the list is done with the list, so typing goes on.
    liveText.current?.focus()
    if (liveText.current?.style("fontFamily", fontFamily)) return
    patchSelected(textOnly(() => ({ fontFamily })))
  }
  const setSize = (fontSize: number) => {
    if (liveText.current?.style("fontSize", `${fontSize}px`)) return
    patchSelected(textOnly(() => ({ fontSize })))
  }

  return (
    <FloatingBar label="Text tools">
      <FontPicker value={(editing && inline?.fontFamily) || el.fontFamily} onPick={setFont} />
      <Stepper
        label="Font size"
        value={Math.round((editing && inline?.fontSize) || el.fontSize)}
        step={4}
        min={8}
        max={400}
        onChange={setSize}
      />
      <BarDivider />
      <ToolButton
        label="Text colour"
        className={ICON_WHEN_NARROW}
        onClick={() => studioUi.openColour("text")}
      >
        <span
          aria-hidden
          className="size-4 rounded-full border border-control-line"
          style={{ background: (editing && inline?.color) || el.color }}
        />
        <Words>Colour</Words>
      </ToolButton>
      <ToolButton
        label="Bold"
        tip={`Bold  ${KEY.bold}`}
        icon={BoldIcon}
        pressed={on.bold}
        onClick={() => toggleInline("bold", el)}
      />
      <ToolButton
        label="Italic"
        tip={`Italic  ${KEY.italic}`}
        icon={ItalicIcon}
        pressed={on.italic}
        onClick={() => toggleInline("italic", el)}
      />
      <ToolButton
        label="Underline"
        tip={`Underline  ${KEY.underline}`}
        icon={UnderlineIcon}
        pressed={on.underline}
        onClick={() => toggleInline("underline", el)}
      />
      <ParagraphPopover el={el} />
      <Tail panels={[EFFECTS]} />
    </FloatingBar>
  )
}

/** Alignment, lists and spacing: the paragraph settings, folded into one popover. */
function ParagraphPopover({ el }: { el: TextElement }) {
  const align = ALIGN.find((a) => a.id === el.align) ?? ALIGN[0]!
  const list = el.list ?? "none"
  return (
    <StudioPopover
      label="Paragraph"
      onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
      trigger={<ToolButton label="Paragraph" tip="Align, lists and spacing" icon={align.icon} />}
    >
      <div className="flex items-center justify-between gap-2" role="group" aria-label="Align">
        {ALIGN.map((a) => (
          <ToolButton
            key={a.id}
            label={a.label}
            icon={a.icon}
            pressed={el.align === a.id}
            onClick={() => patchSelected(textOnly(() => ({ align: a.id })))}
          />
        ))}
      </div>
      <div className="mt-3 flex gap-1.5" role="group" aria-label="List">
        {LISTS.map((l) => (
          <Chip
            key={l.id}
            on={list === l.id}
            onClick={() => patchSelected(textOnly(() => ({ list: l.id })))}
          >
            {l.label}
          </Chip>
        ))}
      </div>
      <SliderRow
        label="Letter spacing"
        value={Math.round(el.letterSpacing)}
        min={-20}
        max={100}
        onStart={sliderStart}
        onChange={(letterSpacing) => {
          liveText.current?.clear("letterSpacing")
          patchSelected(
            textOnly(() => ({ letterSpacing })),
            false,
          )
        }}
      />
      <SliderRow
        label="Line spacing"
        value={el.lineHeight}
        min={0.8}
        max={3}
        step={0.05}
        onStart={sliderStart}
        onChange={(lineHeight) =>
          patchSelected(
            textOnly(() => ({ lineHeight })),
            false,
          )
        }
      />
    </StudioPopover>
  )
}
