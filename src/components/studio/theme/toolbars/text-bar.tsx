import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  ChevronDownIcon,
  ItalicIcon,
  MoveIcon,
  SparklesIcon,
  TypeIcon,
  UnderlineIcon,
  UnfoldVerticalIcon,
  type LucideIcon,
} from "lucide-react"
import type { BroadcastTheme } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import {
  BarDivider,
  FloatingBar,
  StudioMenu,
  StudioPopover,
  ToolButton,
  type MenuEntry,
  type MenuSpec,
} from "../../shell"
import { SliderRow, Stepper } from "../../fields"
import { themeUi, useThemeUi } from "../studio-ui"
import { familyName } from "../fonts"
import { useLayoutAlign, useSongMode, useVerseName, useVerseText } from "../words"
import { colourEdit, draft, setLayout, setRole, step, type TextRole } from "../actions"
import { menuOpen } from "../drawers/menu"
import { ICON_WHEN_NARROW, isFolded } from "./folds"
import { ColourButton, Words, Folds, LayerMenu } from "./parts"

const ALIGNS: { id: "left" | "center" | "right"; label: string; icon: LucideIcon }[] = [
  { id: "left", label: "Left", icon: AlignLeftIcon },
  { id: "center", label: "Centre", icon: AlignCenterIcon },
  { id: "right", label: "Right", icon: AlignRightIcon },
]

const POSITIONS: { anchor: BroadcastTheme["layout"]["anchor"]; label: string }[] = [
  { anchor: "top-center", label: "Top" },
  { anchor: "center", label: "Middle" },
  { anchor: "bottom-center", label: "Bottom" },
]

export function TextBar({ role }: { role: TextRole }) {
  const verseText = useVerseText()
  const reference = useBroadcastStore((s) => s.draftTheme?.reference)
  const style = role === "verse" ? verseText : reference
  // Only the fields shown: a drag moves the words through the layout's offsets.
  const textAlign = useBroadcastStore((s) => s.draftTheme?.layout.textAlign)
  const referenceGap = useBroadcastStore((s) => s.draftTheme?.layout.referenceGap)
  const panel = useThemeUi((s) => s.panel)
  const song = useSongMode()
  const verseName = useVerseName()
  const layoutAlign = useLayoutAlign()
  if (!style || !textAlign) return null
  const align = style.horizontalAlign ?? layoutAlign ?? textAlign
  const AlignIcon = ALIGNS.find((a) => a.id === align)?.icon ?? AlignCenterIcon
  const bold = style.fontWeight >= 600
  const italic = style.fontStyle === "italic"
  const underline = style.textDecoration === "underline"
  const name = role === "verse" ? verseName : song ? "Title" : "Reference"
  // A hymn's title sits where its layout puts it: it has no align or position of its own.
  const placed = !(song && role === "reference")
  const alignSpec = () =>
    ALIGNS.map((a) => ({
      label: a.label,
      icon: a.icon,
      checked: a.id === align,
      onSelect: () => setRole(role, { horizontalAlign: a.id }),
    }))
  const positionSpec = (): MenuSpec => [
    ...POSITIONS.map((p) => ({
      label: p.label,
      checked: draft()?.layout.anchor === p.anchor,
      onSelect: () => setLayout({ anchor: p.anchor, offsetX: 0, offsetY: 0 }),
    })),
    // Hymn slides put the title in the footer, so only scripture has these.
    ...(song
      ? []
      : ([
          "separator",
          {
            label: "Reference above",
            checked: draft()?.reference.position === "above",
            onSelect: () => setRole("reference", { position: "above" }),
          },
          {
            label: "Reference below",
            checked: draft()?.reference.position === "below",
            onSelect: () => setRole("reference", { position: "below" }),
          },
        ] as MenuSpec)),
  ]
  // What More holds once the bar folds: a submenu has no separators.
  const folds = (): MenuSpec => [
    ...(placed && isFolded("mid") ? [{ label: "Align", icon: AlignIcon, items: alignSpec() }] : []),
    ...(placed && isFolded("wide")
      ? [
          {
            label: "Position",
            icon: MoveIcon,
            items: positionSpec().filter((e): e is MenuEntry => e !== "separator"),
          },
        ]
      : []),
    ...(isFolded("wide")
      ? [
          {
            label: "Effects",
            icon: SparklesIcon,
            checked: themeUi.get().panel === "effects",
            onSelect: () => themeUi.togglePanel("effects"),
          },
        ]
      : []),
  ]
  return (
    <FloatingBar label={`${name} tools`}>
      <ToolButton
        label={`Font: ${familyName(style.fontFamily)}`}
        tip="Fonts"
        pressed={panel === "fonts"}
        onClick={() => themeUi.togglePanel("fonts")}
        className="w-10 px-0 @min-[648px]/stage:w-28 @min-[648px]/stage:justify-between @min-[648px]/stage:px-3 @min-[1200px]/stage:w-44"
      >
        <TypeIcon className="size-[18px] @min-[648px]/stage:hidden" aria-hidden />
        <span
          className="hidden truncate @min-[648px]/stage:block"
          style={{ fontFamily: style.fontFamily }}
        >
          {familyName(style.fontFamily)}
        </span>
        <ChevronDownIcon
          className="hidden size-4 shrink-0 opacity-70 @min-[648px]/stage:block"
          aria-hidden
        />
      </ToolButton>
      <Stepper
        label="Font size"
        value={style.fontSize}
        step={2}
        min={12}
        max={240}
        onChange={(fontSize) => setRole(role, { fontSize })}
      />
      <span className="hidden px-1 text-compact text-text-3 @min-[1200px]/stage:inline" aria-hidden>
        pt
      </span>
      <BarDivider />
      <ColourButton
        label="Text colour"
        value={style.color}
        onChange={colourEdit((color) => setRole(role, { color }, false))}
      />
      <ToolButton
        label="Bold"
        icon={BoldIcon}
        pressed={bold}
        onClick={() => setRole(role, { fontWeight: bold ? 400 : 700 })}
      />
      <ToolButton
        label="Italic"
        icon={ItalicIcon}
        pressed={italic}
        onClick={() => setRole(role, { fontStyle: italic ? "normal" : "italic" })}
      />
      <ToolButton
        label="Underline"
        icon={UnderlineIcon}
        pressed={underline}
        onClick={() => setRole(role, { textDecoration: underline ? "none" : "underline" })}
      />
      {placed && (
        <Folds at="mid">
          <StudioMenu
            onOpenChange={menuOpen}
            trigger={<ToolButton label="Align" icon={AlignIcon} />}
            spec={alignSpec}
          />
        </Folds>
      )}
      <StudioPopover
        label="Spacing"
        onOpenChange={menuOpen}
        trigger={
          <ToolButton label="Spacing" icon={UnfoldVerticalIcon} className={ICON_WHEN_NARROW}>
            <Words>Spacing</Words>
          </ToolButton>
        }
      >
        {role === "verse" && "lineHeight" in style && (
          <SliderRow
            label="Line spacing"
            value={style.lineHeight}
            min={0.9}
            max={2.4}
            step={0.05}
            onStart={step}
            onChange={(lineHeight) => setRole(role, { lineHeight }, false)}
          />
        )}
        <SliderRow
          label="Letter spacing"
          value={style.letterSpacing}
          min={0}
          max={20}
          unit=" px"
          onStart={step}
          onChange={(letterSpacing) => setRole(role, { letterSpacing }, false)}
        />
        {role === "verse" && !song && (
          <SliderRow
            label="Gap to reference"
            value={referenceGap ?? 30}
            min={0}
            max={120}
            unit=" px"
            onStart={step}
            onChange={(referenceGap) => setLayout({ referenceGap }, false)}
          />
        )}
      </StudioPopover>
      <Folds at="wide">
        {placed && (
          <StudioMenu
            onOpenChange={menuOpen}
            trigger={<ToolButton label="Position" icon={MoveIcon} />}
            spec={positionSpec}
          />
        )}
        <BarDivider />
        <ToolButton
          label="Effects"
          icon={SparklesIcon}
          pressed={panel === "effects"}
          onClick={() => themeUi.togglePanel("effects")}
        >
          Effects
        </ToolButton>
      </Folds>
      <LayerMenu layer={role} folds={folds} />
    </FloatingBar>
  )
}
