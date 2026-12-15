/** The bar above the slide: one for the words, the background, the logo and the shade. */
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FlipHorizontal2Icon,
  ItalicIcon,
  MoveIcon,
  PaletteIcon,
  RefreshCwIcon,
  WandSparklesIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SplitIcon,
  TypeIcon,
  UnderlineIcon,
  UnfoldVerticalIcon,
  type LucideIcon,
} from "lucide-react"
import { useRef, type ReactNode } from "react"
import type { BroadcastTheme } from "@/types/broadcast"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { isChorusSlide } from "@/lib/song-style"
import { pickThemeBackgroundImage } from "@/lib/theme-designer-files"
import { useBroadcastStore } from "@/stores"
import {
  BarDivider,
  FloatingBar,
  StudioMenu,
  StudioPopover,
  ToolButton,
  type MenuEntry,
  type MenuSpec,
} from "../shell"
import { SliderRow, Stepper } from "../fields"
import { ColourPicker, type ColourStep } from "../colour-picker"
import { chorusOnShow, themeUi, useThemeUi } from "./studio-ui"
import { familyName } from "./fonts"
import { useLayoutAlign, useSongMode, useVerseName, useVerseText } from "./words"
import { LayoutBar } from "./song-drawers"
import {
  colourEdit,
  draft,
  edit,
  editorGradient,
  keepLook,
  leaveLook,
  logoOf,
  pickPhoto,
  removeLabel,
  removeOverlay,
  setFocus,
  setLabel,
  setPhoto,
  setLayer,
  setLayout,
  setRole,
  showPart,
  step,
  themeColours,
  themeGradientCss,
  updateOverlay,
  withLogo,
  type TextRole,
} from "./actions"

const menuOpen = (o: boolean) => themeUi.set({ menuOpen: o })

function ColourButton({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (hex: string, final: ColourStep) => void
}) {
  return (
    <StudioPopover
      label={label}
      className="w-80"
      onOpenChange={menuOpen}
      trigger={
        <ToolButton label={label}>
          <span
            aria-hidden
            className="size-5 rounded-full border border-control-line"
            style={{ background: value }}
          />
        </ToolButton>
      }
    >
      <ColourPicker value={value} onChange={onChange} documentColours={themeColours(draft())} />
    </StudioPopover>
  )
}

/*
 * The bars fit the stage at three widths. Measured in Chromium, the stage is
 * 564px at 1024 x 600 with the drawer or any side panel open (894px with both
 * shut), 820px at 1280 x 800 (1150px shut) and 1460px at 1920 x 1080.
 *
 * - 1200px and wider: every tool shows with its words. The text bar is 855px.
 *   The Scripture row also holds the screen name and the 144px edge guide,
 *   so it needs 1199px with its padding and gaps.
 * - Under 1200px: Position and Effects move into More, buttons with words
 *   show only their icon and keep their name, and the font picker narrows.
 *   The text bar is then 557px. With the 44px edge guide, the row needs 645px.
 * - Under 648px: Align moves into More too and the font picker shows only an
 *   icon. The text bar is then 443px.
 *
 * The Song bar has the stage less 64px, so these points fit it too.
 */

/** Words on a bar button. Under 1200px the button shows only its icon. */
function Words({ children }: { children: ReactNode }) {
  return <span className="hidden @min-[1200px]/stage:inline">{children}</span>
}
/** Makes a button with Words round once its words hide. */
const ICON_WHEN_NARROW = "@max-[1200px]/stage:w-10 @max-[1200px]/stage:px-0"

/** Folded tools showing in the bar right now. Each is null or hidden once its tools fold. */
const shown: { wide: HTMLElement | null; mid: HTMLElement | null } = { wide: null, mid: null }
const isFolded = (at: "wide" | "mid") => {
  const node = shown[at]
  return !node || node.getClientRects().length === 0
}

/** Tools that sit in the bar on a wide stage and move into More when it narrows. */
function Folds({ at, children }: { at: "wide" | "mid"; children: ReactNode }) {
  return (
    <span
      ref={(node) => {
        shown[at] = node
      }}
      data-folds={at}
      className={cn(
        "hidden items-center gap-0.5",
        at === "wide" ? "@min-[1200px]/stage:flex" : "@min-[648px]/stage:flex",
      )}
    >
      {children}
    </span>
  )
}

function LayerMenu({
  layer,
  extra = [],
  folds,
}: {
  layer: string
  extra?: MenuSpec
  /** The tools folded out of the bar, read when the menu opens. */
  folds?: () => MenuSpec
}) {
  return (
    <StudioMenu
      onOpenChange={menuOpen}
      align="end"
      trigger={<ToolButton label="More options" icon={EllipsisIcon} />}
      spec={() => {
        const locked = !!draft()?.layers?.[layer]?.locked
        const folded = folds?.() ?? []
        return [
          ...folded,
          ...(folded.length ? (["separator"] as MenuSpec) : []),
          ...extra,
          ...(extra.length ? (["separator"] as MenuSpec) : []),
          { label: "Hide", onSelect: () => setLayer(layer, { hidden: true }) },
          {
            label: locked ? "Unlock" : "Lock",
            onSelect: () => setLayer(layer, { locked: !locked }),
          },
        ]
      }}
    />
  )
}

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

function TextBar({ role }: { role: TextRole }) {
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

/** What the background colour button shows: the gradient, the colour, or nothing for a photo. */
function useBackgroundFill(): string | null {
  return useBroadcastStore((s) => {
    const bg = s.draftTheme?.background
    if (!bg) return null
    if (bg.type === "gradient" && bg.gradient) return themeGradientCss(editorGradient(bg.gradient))
    return bg.type === "solid" ? bg.color : null
  })
}

function BackgroundBar() {
  const type = useBroadcastStore((s) => s.draftTheme?.background.type)
  const fill = useBackgroundFill()
  const panel = useThemeUi((s) => s.panel)
  const compare = useThemeUi((s) => s.compare)
  const picture = type === "image" || type === "video"
  return (
    <FloatingBar label="Background tools">
      <ToolButton
        label="Background colour"
        tip="Colour or gradient"
        pressed={panel === "colour"}
        onClick={() => themeUi.togglePanel("colour")}
      >
        {fill ? (
          <span
            aria-hidden
            className="size-5 rounded-full border border-control-line"
            style={{ background: fill }}
          />
        ) : (
          <PaletteIcon className="size-[18px]" aria-hidden />
        )}
      </ToolButton>
      <ToolButton
        label={type === "image" ? "Replace photo" : "Add a photo"}
        icon={RefreshCwIcon}
        className={ICON_WHEN_NARROW}
        onClick={async () => {
          const src = await pickPhoto()
          if (src) setPhoto(src)
        }}
      >
        <Words>{type === "image" ? "Replace" : "Add a photo"}</Words>
      </ToolButton>
      <ToolButton
        label="Filters"
        icon={WandSparklesIcon}
        tip={picture ? "Filters" : "Filters work on a photo or video"}
        disabled={!picture}
        pressed={panel === "filters"}
        onClick={() => themeUi.togglePanel("filters")}
        className={ICON_WHEN_NARROW}
      >
        <Words>Filters</Words>
      </ToolButton>
      <ToolButton
        label="Adjust"
        icon={SlidersHorizontalIcon}
        tip={picture ? "Adjust photo" : "Adjust works on a photo or video"}
        disabled={!picture}
        pressed={panel === "adjust"}
        onClick={() => themeUi.togglePanel("adjust")}
        className={ICON_WHEN_NARROW}
      >
        <Words>Adjust</Words>
      </ToolButton>
      <StudioMenu
        onOpenChange={menuOpen}
        trigger={
          <ToolButton
            label="Position"
            tip={picture ? "Photo position" : "Position works on a photo or video"}
            icon={MoveIcon}
            disabled={!picture}
          />
        }
        spec={[
          {
            label: "Move the photo",
            hint: "Double-click",
            onSelect: () => themeUi.set({ movePhoto: true, panel: null, compare: false }),
          },
          { label: "Centre the photo", onSelect: () => setFocus(null) },
        ]}
      />
      <ToolButton
        label="Compare"
        icon={SplitIcon}
        tip={type === "image" ? "Before and after" : "Compare works on a photo"}
        disabled={type !== "image"}
        pressed={compare}
        onClick={() => themeUi.set({ compare: !compare })}
        className={ICON_WHEN_NARROW}
      >
        <Words>Compare</Words>
        {compare && (
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-action @max-[1200px]/stage:hidden"
          />
        )}
      </ToolButton>
      <LayerMenu
        layer="background"
        extra={
          type === "image"
            ? [
                {
                  label: "Remove photo",
                  hint: "Del",
                  onSelect: () =>
                    edit((t) => ({
                      ...t,
                      background: {
                        ...t.background,
                        type: "solid",
                        image: null,
                        adjust: null,
                        filter: null,
                        focus: null,
                      },
                    })),
                },
              ]
            : []
        }
      />
    </FloatingBar>
  )
}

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

function LogoBar() {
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
          const src = await pickThemeBackgroundImage()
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

function LabelBar() {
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

function ShadeBar() {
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

/** Replaces the toolbar while a look is on trial. */
export function LookBar() {
  const trial = useThemeUi((s) => s.trial)
  const song = useSongMode()
  const hasChorus = useThemeUi((s) => s.samples.some((x) => isChorusSlide(x.verse)))
  const onChorus = useThemeUi(chorusOnShow)
  if (!trial) return null
  return (
    <div
      role="toolbar"
      aria-label="Look preview"
      className="pointer-events-auto flex h-14 min-w-0 items-center gap-2 rounded-full bg-control py-1.5 pr-1.5 pl-5 shadow-lifted"
    >
      {/* A long name gives way to the buttons, and on a narrow stage so does
          "Previewing". The tooltip has all of the name. */}
      <span className="flex min-w-0 text-[14px] whitespace-nowrap text-text">
        <span className="shrink-0 @max-[700px]/stage:sr-only">Previewing ·&nbsp;</span>
        <span data-look-name title={trial.name} className="min-w-0 truncate font-semibold">
          {trial.name}
        </span>
      </span>
      <Button className="ml-3" onClick={keepLook}>
        Use this look
      </Button>
      <Button variant="ghost" onClick={leaveLook}>
        Go back
      </Button>
      {song && hasChorus && (
        <div
          role="group"
          aria-label="See the look on"
          className="ml-1 flex shrink-0 rounded-full bg-inset p-1"
        >
          {(
            [
              [false, "Verse"],
              [true, "Chorus"],
            ] as const
          ).map(([chorus, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={onChorus === chorus}
              onClick={() => showPart(chorus)}
              className={cn(
                "h-9 rounded-full px-3.5 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
                onChorus === chorus && "bg-chalk text-ink hover:bg-chalk",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The toolbar for whatever is picked on the slide. */
export function ThemeToolbar() {
  const previewing = useThemeUi((s) => !!s.trial)
  const sel = useThemeUi((s) => s.sel)
  if (previewing) return <LookBar />
  if (sel === "verse" || sel === "reference")
    return <TextBar role={sel === "verse" ? "verse" : "reference"} />
  if (sel === "background") return <BackgroundBar />
  if (sel === "logo") return <LogoBar />
  if (sel === "label") return <LabelBar />
  if (sel === "shade") return <ShadeBar />
  return <LayoutBar />
}
