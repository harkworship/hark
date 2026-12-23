/**
 * The floating toolbar over the stage. It changes with the selection: text,
 * photo, shape, video, several items, or the slide itself when nothing is
 * picked. Deep settings open in the side panel. Quick ones sit right here.
 */
import { useState, type ReactNode } from "react"
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BlendIcon,
  BoldIcon,
  CheckIcon,
  ChevronDownIcon,
  CropIcon,
  EllipsisIcon,
  FlipHorizontal2Icon,
  FlipVertical2Icon,
  FrameIcon,
  GroupIcon,
  ImageIcon,
  ItalicIcon,
  LockIcon,
  LockOpenIcon,
  MoveIcon,
  PaintBucketIcon,
  RepeatIcon,
  RotateCcwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  TypeIcon,
  UnderlineIcon,
  UngroupIcon,
  Volume2Icon,
  VolumeXIcon,
  WandSparklesIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useFonts } from "@/hooks/use-fonts"
import { usePresentationStore } from "@/stores/presentation-store"
import type {
  ImageElement,
  ShapeElement,
  SlideElement,
  TextElement,
  VideoElement,
} from "@/types/presentation"
import { flipPatch } from "@/lib/element-look"
import { cssFamily } from "@/lib/rich-text"
import { gradientCss } from "@/lib/slide-style"
import { SCREEN_SHAPES, screenShape } from "@/lib/screen-geometry"
import { cn } from "@/lib/utils"
import {
  BarDivider,
  Chip,
  FloatingBar,
  StudioMenu,
  StudioPopover,
  ToolButton,
  type MenuSpec,
} from "../shell"
import { NumberField, SliderRow, Stepper } from "../fields"
import { CROP_RATIOS, clampRect, fitRatio } from "../crop"
import { act, liveText, patchSelected, refocusIfLost } from "./actions"
import { alignItems, elementMenu } from "./menus"
import { useSelected, useThemeMode } from "./hooks"
import { studioUi, useStudioUi, type SidePanel } from "./studio-ui"

const ps = () => usePresentationStore.getState()

export function ContextToolbar() {
  const sel = useSelected()
  const crop = useStudioUi((s) => s.crop)
  const editing = useStudioUi((s) => s.editingTextId)

  const first = sel[0]
  let bar: ReactNode
  if (crop) bar = <CropBar />
  else if (!first) bar = <SlideBar />
  else if (sel.length > 1) bar = <MultiBar sel={sel} />
  else if (first.locked) bar = <LockedBar />
  else if (first.type === "text") bar = <TextBar el={first} editing={editing === first.id} />
  else if (first.type === "image") bar = <ImageBar el={first} />
  else if (first.type === "shape") bar = <ShapeBar el={first} />
  else if (first.type === "video") bar = <VideoBar el={first} />
  else bar = <SlideBar />

  return (
    <div
      className="pointer-events-none flex justify-center"
      // While typing, toolbar clicks must not take the caret out of the text.
      onMouseDownCapture={(e) => {
        const t = e.target as HTMLElement
        if (studioUi.get().editingTextId && t.tagName !== "INPUT") e.preventDefault()
      }}
    >
      {bar}
    </div>
  )
}

// Shared pieces

function PanelButton({
  panel,
  label,
  icon,
  className,
  children,
}: {
  panel: SidePanel
  label: string
  icon?: LucideIcon
  className?: string
  children?: ReactNode
}) {
  const open = useStudioUi((s) => s.panel === panel)
  return (
    <ToolButton
      label={label}
      icon={icon}
      pressed={open}
      aria-expanded={open}
      className={className}
      onClick={() => studioUi.openPanel(panel)}
    >
      {children}
    </ToolButton>
  )
}

/*
 * The bars fit the stage at three widths. The stage is the space between the
 * rail and the side panel: 564px at the smallest window (1024px) with a panel
 * open, 820px at 1280px, and 1460px at 1920px.
 *
 * - 1200px and wider: every tool shows with its words. The text bar is the
 *   widest at about 930px, and the slide label beside it can take 190px.
 * - Under 1200px: the panels at the end of a bar (Effects, Position, Animate)
 *   move into More, buttons with words show only their icon and keep their
 *   name, and the font picker narrows. The text bar is then about 510px.
 * - Under 640px: the font picker shows only an icon, and the text bar is
 *   about 440px.
 */

/** Words on a bar button. Under 1200px the button shows only its icon. */
function Words({ children }: { children: ReactNode }) {
  return <span className="hidden @min-[1200px]/stage:inline">{children}</span>
}
/** Makes a button with Words round once its words hide. */
const ICON_WHEN_NARROW = "@max-[1200px]/stage:w-10 @max-[1200px]/stage:px-0"

/** The folded tools showing in the bar right now, or null under 1200px. */
let shownFolds: HTMLElement | null = null
const folded = () => !shownFolds || shownFolds.getClientRects().length === 0

/** Tools that sit in the bar on a wide stage and move into More under 1200px. */
function Folds({ children }: { children: ReactNode }) {
  return (
    <span
      ref={(node) => {
        shownFolds = node
      }}
      data-folds
      className="hidden items-center gap-0.5 @min-[1200px]/stage:flex"
    >
      {children}
    </span>
  )
}

interface FoldPanel {
  panel: SidePanel
  label: string
  icon: LucideIcon
}
const EFFECTS: FoldPanel = { panel: "effects", label: "Effects", icon: SparklesIcon }
const POSITION: FoldPanel = { panel: "position", label: "Position", icon: MoveIcon }
const ANIMATE: FoldPanel = { panel: "animate", label: "Animate", icon: WandSparklesIcon }

function MoreButton({ fold = [] }: { fold?: FoldPanel[] }) {
  const spec = (): MenuSpec => {
    if (fold.length === 0 || !folded()) return elementMenu()
    const open = studioUi.get().panel
    return [
      ...fold.map((f) => ({
        label: f.label,
        icon: f.icon,
        checked: open === f.panel,
        onSelect: () => studioUi.openPanel(f.panel),
      })),
      "separator" as const,
      ...elementMenu(),
    ]
  }
  return (
    <StudioMenu
      align="end"
      spec={spec}
      onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
      trigger={<ToolButton label="More" icon={EllipsisIcon} />}
    />
  )
}

/**
 * The panels at the end of a bar, Position and Animate, then More. Under
 * 1200px the panels move into More.
 */
function Tail({ panels = [] }: { panels?: FoldPanel[] }) {
  const fold = [...panels, POSITION, ANIMATE]
  return (
    <>
      <Folds>
        {panels.length > 0 && <BarDivider />}
        {panels.map((p) => (
          <PanelButton key={p.panel} {...p}>
            {p.label}
          </PanelButton>
        ))}
        <BarDivider />
        <PanelButton {...POSITION}>Position</PanelButton>
        <PanelButton {...ANIMATE}>Animate</PanelButton>
      </Folds>
      <MoreButton fold={fold} />
    </>
  )
}

function ColourButton({
  label,
  colour,
  background,
  onClick,
  icon: Icon,
}: {
  label: string
  colour: string
  /** A CSS background for the bar, such as a gradient. It wins over `colour`. */
  background?: string
  onClick: () => void
  icon: LucideIcon
}) {
  return (
    <ToolButton label={label} onClick={onClick} className="w-10 flex-col gap-0 px-0">
      <Icon className="size-[16px]" aria-hidden />
      <span
        aria-hidden
        className="h-[4px] w-5 rounded-full border border-control-line"
        style={{ background: background ?? colour }}
      />
    </ToolButton>
  )
}

/** A button whose glyph is the border or line itself, in its own colour. */
function StrokeButton({
  label,
  colour,
  line,
  onClick,
}: {
  label: string
  colour: string
  line: boolean
  onClick: () => void
}) {
  return (
    <ToolButton label={label} onClick={onClick} className="w-10 px-0">
      {line ? (
        <span
          aria-hidden
          className="h-[3px] w-5 -rotate-45 rounded-full outline outline-1 outline-control-line"
          style={{ background: colour }}
        />
      ) : (
        <span
          aria-hidden
          className="size-[18px] border-[3px] outline outline-1 outline-control-line"
          style={{ borderColor: colour, borderRadius: 4 }}
        />
      )}
    </ToolButton>
  )
}

/** One undo step when a slider starts, then live changes without history. */
const sliderStart = () => ps().snapshot()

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

function TextBar({ el, editing }: { el: TextElement; editing: boolean }) {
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
        tip="Bold  Ctrl B"
        icon={BoldIcon}
        pressed={on.bold}
        onClick={() => toggleInline("bold", el)}
      />
      <ToolButton
        label="Italic"
        tip="Italic  Ctrl I"
        icon={ItalicIcon}
        pressed={on.italic}
        onClick={() => toggleInline("italic", el)}
      />
      <ToolButton
        label="Underline"
        tip="Underline  Ctrl U"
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

const FONT_LIMIT = 120

/** Fonts listed in their own face, with a search box for long system lists. */
export function FontPicker({
  value,
  onPick,
  block,
}: {
  value: string
  onPick: (f: string) => void
  /** A full-width row with the font name always showing, for a side panel. */
  block?: boolean
}) {
  const fonts = useFonts()
  const [query, setQuery] = useState("")
  const q = query.trim().toLowerCase()
  const matches = q ? fonts.filter((f) => f.toLowerCase().includes(q)) : fonts
  const shown = matches.slice(0, FONT_LIMIT)
  const name = (f: string) => f.split(",")[0]!.replace(/["']/g, "")

  return (
    <StudioPopover
      label="Fonts"
      align="start"
      className="w-80 p-2"
      onOpenChange={(o) => {
        if (!o) setQuery("")
        studioUi.set({ menuOpen: o })
      }}
      trigger={
        <ToolButton
          label={`Font: ${name(value)}`}
          tip="Font"
          className={
            block
              ? "w-full justify-between bg-control px-3"
              : "w-10 px-0 @min-[640px]/stage:w-28 @min-[640px]/stage:justify-between @min-[640px]/stage:px-3 @min-[1200px]/stage:w-40"
          }
        >
          {!block && <TypeIcon className="size-[18px] @min-[640px]/stage:hidden" aria-hidden />}
          <span
            className={cn("truncate", !block && "hidden @min-[640px]/stage:block")}
            style={{ fontFamily: value }}
          >
            {name(value)}
          </span>
          <ChevronDownIcon
            className={cn(
              "size-4 shrink-0 text-text-3",
              !block && "hidden @min-[640px]/stage:block",
            )}
            aria-hidden
          />
        </ToolButton>
      }
    >
      <label className="flex h-10 items-center gap-2 rounded-sm bg-inset px-3 focus-within:shadow-focus">
        <SearchIcon className="size-4 text-text-3" aria-hidden />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search fonts"
          aria-label="Search fonts"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-text-3"
        />
      </label>
      <div role="listbox" aria-label="Fonts" className="mt-2 max-h-80 overflow-y-auto">
        {shown.map((f) => (
          <button
            key={f}
            type="button"
            role="option"
            aria-selected={f === value}
            onClick={() => onPick(f)}
            className={cn(
              "flex h-10 w-full items-center rounded-sm px-3 text-left text-[16px] text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
              f === value && "bg-control-hover",
            )}
            style={{ fontFamily: cssFamily(f) }}
          >
            <span className="truncate">{name(f)}</span>
          </button>
        ))}
        {shown.length === 0 && (
          <p className="px-3 py-4 text-compact text-text-3">No font matches “{query}”.</p>
        )}
        {matches.length > shown.length && (
          <p className="px-3 py-2 text-compact text-text-3">
            Type to find the other {matches.length - shown.length} fonts.
          </p>
        )}
      </div>
    </StudioPopover>
  )
}

// Photo

function ImageBar({ el }: { el: ImageElement }) {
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

function CropBar() {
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

// Shape

function ShapeBar({ el }: { el: ShapeElement }) {
  const line = el.shape === "line"
  return (
    <FloatingBar label="Shape tools">
      {!line && (
        <ColourButton
          label="Fill colour"
          icon={PaintBucketIcon}
          colour={el.fill}
          background={
            el.fillType === "gradient" && el.fillGradient ? gradientCss(el.fillGradient) : undefined
          }
          onClick={() => studioUi.openColour("fill")}
        />
      )}
      <StrokeButton
        label={line ? "Line colour" : "Border colour"}
        line={line}
        colour={el.stroke}
        onClick={() => studioUi.openColour("stroke")}
      />
      <StudioPopover
        label={line ? "Line" : "Border and corners"}
        onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
        trigger={
          <ToolButton
            label={line ? "Line weight" : "Border and corners"}
            icon={SlidersHorizontalIcon}
          >
            {line ? "Weight" : "Border"}
          </ToolButton>
        }
      >
        <SliderRow
          label={line ? "Weight" : "Border width"}
          value={el.strokeWidth}
          min={0}
          max={60}
          unit="px"
          onStart={sliderStart}
          onChange={(strokeWidth) =>
            patchSelected((e) => (e.type === "shape" ? { strokeWidth } : null), false)
          }
        />
        {el.shape === "rect" && (
          <SliderRow
            label="Corner rounding"
            value={el.radius}
            min={0}
            max={Math.round(Math.min(el.w, el.h) / 2)}
            unit="px"
            onStart={sliderStart}
            onChange={(radius) =>
              patchSelected((e) => (e.type === "shape" ? { radius } : null), false)
            }
          />
        )}
      </StudioPopover>
      <Tail />
    </FloatingBar>
  )
}

// Video

function VideoBar({ el }: { el: VideoElement }) {
  return (
    <FloatingBar label="Video tools">
      <ToolButton
        label="Loop"
        tip={el.loop ? "Plays on repeat" : "Plays once"}
        icon={RepeatIcon}
        pressed={el.loop}
        onClick={() => ps().updateElement(el.id, { loop: !el.loop })}
      >
        Loop
      </ToolButton>
      <ToolButton
        label="Sound"
        tip={el.mute ? "Sound off" : "Sound on"}
        icon={el.mute ? VolumeXIcon : Volume2Icon}
        pressed={!el.mute}
        onClick={() => ps().updateElement(el.id, { mute: !el.mute })}
      >
        Sound
      </ToolButton>
      <Tail />
    </FloatingBar>
  )
}

// Several items

function MultiBar({ sel }: { sel: SlideElement[] }) {
  const grouped = sel.some((e) => e.groupId)
  const allLocked = sel.every((e) => e.locked)
  const alignSpec: MenuSpec = [
    ...alignItems(false),
    "separator",
    { label: "Align to slide", items: alignItems(true) },
  ]
  const distSpec: MenuSpec = [
    { label: "Space evenly across", onSelect: () => act.distribute("x"), disabled: sel.length < 3 },
    { label: "Space evenly down", onSelect: () => act.distribute("y"), disabled: sel.length < 3 },
  ]
  const menu = (o: boolean) => studioUi.set({ menuOpen: o })
  return (
    <FloatingBar label="Selection tools">
      <span className="px-3 text-[14px] font-medium text-text-2">{sel.length} selected</span>
      <BarDivider />
      <StudioMenu
        spec={alignSpec}
        title="Line up with each other"
        onOpenChange={menu}
        trigger={
          <ToolButton label="Align">
            Align <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
          </ToolButton>
        }
      />
      <StudioMenu
        spec={distSpec}
        title={sel.length < 3 ? "Pick three or more items" : undefined}
        onOpenChange={menu}
        trigger={
          <ToolButton label="Distribute">
            Distribute <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
          </ToolButton>
        }
      />
      {grouped ? (
        <ToolButton
          label="Ungroup"
          tip="Ungroup  Ctrl Shift G"
          icon={UngroupIcon}
          className={ICON_WHEN_NARROW}
          onClick={act.ungroup}
        >
          <Words>Ungroup</Words>
        </ToolButton>
      ) : (
        <ToolButton
          label="Group"
          tip="Group  Ctrl G"
          icon={GroupIcon}
          className={ICON_WHEN_NARROW}
          onClick={act.group}
        >
          <Words>Group</Words>
        </ToolButton>
      )}
      <ToolButton
        label={allLocked ? "Unlock" : "Lock"}
        tip={allLocked ? "Unlock  Ctrl Shift L" : "Lock  Ctrl Shift L"}
        icon={allLocked ? LockOpenIcon : LockIcon}
        className={ICON_WHEN_NARROW}
        onClick={act.lock}
      >
        <Words>{allLocked ? "Unlock" : "Lock"}</Words>
      </ToolButton>
      <Folds>
        <PanelButton {...ANIMATE} />
      </Folds>
      <MoreButton fold={[ANIMATE]} />
    </FloatingBar>
  )
}

function LockedBar() {
  return (
    <FloatingBar label="Locked item">
      <span className="flex items-center gap-2 px-3 text-[14px] text-text-2">
        <LockIcon className="size-4" aria-hidden />
        Locked
      </span>
      <ToolButton label="Unlock" tip="Unlock  Ctrl Shift L" icon={LockOpenIcon} onClick={act.lock}>
        Unlock
      </ToolButton>
      <MoreButton />
    </FloatingBar>
  )
}

// Nothing selected

const SHAPE_NAMES: Record<string, string> = {
  "16:9": "Widescreen",
  "4:3": "Standard",
  "5:4": "Tall standard",
  "1:1": "Square",
}

function SlideBar() {
  const masterMode = usePresentationStore((s) => s.masterMode)
  const deckSize = usePresentationStore((s) => s.draft?.size)
  const themeMode = useThemeMode()
  const currentShape = deckSize ? screenShape({ width: deckSize.w, height: deckSize.h }) : "16:9"
  const shapeSpec: MenuSpec = SCREEN_SHAPES.map((s) => ({
    label: `${s.label} · ${SHAPE_NAMES[s.label] ?? ""}`,
    hint: s.hint,
    checked: deckSize !== undefined && deckSize.w === s.size.width && deckSize.h === s.size.height,
    onSelect: () => ps().setDeckSize({ w: s.size.width, h: s.size.height }),
  }))

  return (
    <FloatingBar label={masterMode ? "Master tools" : "Slide tools"}>
      <ToolButton
        label="Background colour"
        icon={PaintBucketIcon}
        className={ICON_WHEN_NARROW}
        onClick={() => studioUi.openColour("background")}
      >
        <Words>Background</Words>
      </ToolButton>
      <ToolButton
        label="More backgrounds"
        tip="Colours, gradients, photos and video loops"
        icon={ImageIcon}
        className={ICON_WHEN_NARROW}
        onClick={() => studioUi.openTab("background")}
      >
        <Words>More backgrounds</Words>
      </ToolButton>
      {!themeMode && (
        <>
          <BarDivider />
          <StudioMenu
            spec={shapeSpec}
            title="Slide shape"
            onOpenChange={(menuOpen) => studioUi.set({ menuOpen })}
            trigger={
              <ToolButton label={`Slide shape: ${currentShape}`} tip="Change slide shape">
                <span className="tabular-nums">{currentShape}</span>
                <ChevronDownIcon className="size-4 text-text-3" aria-hidden />
              </ToolButton>
            }
          />
        </>
      )}
      {themeMode && (
        <>
          <BarDivider />
          <PanelButton
            panel="defaults"
            label="Default styles"
            icon={TypeIcon}
            className={ICON_WHEN_NARROW}
          >
            <Words>Default styles</Words>
          </PanelButton>
        </>
      )}
      {(!masterMode || themeMode) && (
        <>
          <BarDivider />
          <PanelButton
            panel="transition"
            label="Transition"
            icon={BlendIcon}
            className={ICON_WHEN_NARROW}
          >
            <Words>Transition</Words>
          </PanelButton>
        </>
      )}
    </FloatingBar>
  )
}
