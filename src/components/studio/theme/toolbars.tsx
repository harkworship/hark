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
  RefreshCwIcon,
  WandSparklesIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SplitIcon,
  UnderlineIcon,
  type LucideIcon,
} from "lucide-react"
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
  type MenuSpec,
} from "../shell"
import { SliderRow, Stepper } from "../fields"
import { ColourPicker } from "../colour-picker"
import { chorusOnShow, themeUi, useThemeUi } from "./studio-ui"
import { familyName } from "./fonts"
import { useLayoutAlign, useSongMode, useVerseName, useVerseText } from "./words"
import { LayoutBar } from "./song-drawers"
import {
  colourEdit,
  draft,
  edit,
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
  onChange: (hex: string, final: boolean) => void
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

function LayerMenu({ layer, extra = [] }: { layer: string; extra?: MenuSpec }) {
  return (
    <StudioMenu
      onOpenChange={menuOpen}
      align="end"
      trigger={<ToolButton label="More options" icon={EllipsisIcon} />}
      spec={() => {
        const locked = !!draft()?.layers?.[layer]?.locked
        return [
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
  const layout = useBroadcastStore((s) => s.draftTheme?.layout)
  const panel = useThemeUi((s) => s.panel)
  const song = useSongMode()
  const verseName = useVerseName()
  const layoutAlign = useLayoutAlign()
  if (!style || !layout) return null
  const align = style.horizontalAlign ?? layoutAlign ?? layout.textAlign
  const AlignIcon = ALIGNS.find((a) => a.id === align)?.icon ?? AlignCenterIcon
  const bold = style.fontWeight >= 600
  const italic = style.fontStyle === "italic"
  const underline = style.textDecoration === "underline"
  const name = role === "verse" ? verseName : song ? "Title" : "Reference"
  // A hymn's title sits where its layout puts it: it has no align or position of its own.
  const placed = !(song && role === "reference")
  return (
    <FloatingBar label={`${name} tools`}>
      <ToolButton
        label={`Font: ${familyName(style.fontFamily)}`}
        tip="Fonts"
        pressed={panel === "fonts"}
        onClick={() => themeUi.togglePanel("fonts")}
        className="w-44 justify-between px-3"
      >
        <span className="truncate" style={{ fontFamily: style.fontFamily }}>
          {familyName(style.fontFamily)}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 opacity-70" aria-hidden />
      </ToolButton>
      <Stepper
        label="Font size"
        value={style.fontSize}
        step={2}
        min={12}
        max={240}
        onChange={(fontSize) => setRole(role, { fontSize })}
      />
      <span className="px-1 text-[13px] text-text-3" aria-hidden>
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
        <StudioMenu
          onOpenChange={menuOpen}
          trigger={<ToolButton label="Align" icon={AlignIcon} />}
          spec={ALIGNS.map((a) => ({
            label: a.label,
            icon: a.icon,
            checked: a.id === align,
            onSelect: () => setRole(role, { horizontalAlign: a.id }),
          }))}
        />
      )}
      <StudioPopover
        label="Spacing"
        onOpenChange={menuOpen}
        trigger={<ToolButton label="Spacing">Spacing</ToolButton>}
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
            value={layout.referenceGap ?? 30}
            min={0}
            max={120}
            unit=" px"
            onStart={step}
            onChange={(referenceGap) => setLayout({ referenceGap }, false)}
          />
        )}
      </StudioPopover>
      {placed && (
        <StudioMenu
          onOpenChange={menuOpen}
          trigger={<ToolButton label="Position" icon={MoveIcon} />}
          spec={() => [
            ...POSITIONS.map((p) => ({
              label: p.label,
              checked: layout.anchor === p.anchor,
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
          ]}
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
      <LayerMenu layer={role} />
    </FloatingBar>
  )
}

function BackgroundBar() {
  const type = useBroadcastStore((s) => s.draftTheme?.background.type)
  const panel = useThemeUi((s) => s.panel)
  const compare = useThemeUi((s) => s.compare)
  const picture = type === "image" || type === "video"
  return (
    <FloatingBar label="Background tools">
      <ToolButton
        label={type === "image" ? "Replace photo" : "Add a photo"}
        icon={RefreshCwIcon}
        onClick={async () => {
          const src = await pickPhoto()
          if (src) setPhoto(src)
        }}
      >
        {type === "image" ? "Replace" : "Add a photo"}
      </ToolButton>
      <ToolButton
        label="Filters"
        icon={WandSparklesIcon}
        tip={picture ? "Filters" : "Filters work on a photo or video"}
        disabled={!picture}
        pressed={panel === "filters"}
        onClick={() => themeUi.togglePanel("filters")}
      >
        Filters
      </ToolButton>
      <ToolButton
        label="Adjust"
        icon={SlidersHorizontalIcon}
        tip={picture ? "Adjust photo" : "Adjust works on a photo or video"}
        disabled={!picture}
        pressed={panel === "adjust"}
        onClick={() => themeUi.togglePanel("adjust")}
      >
        Adjust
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
      >
        Compare
        {compare && <span aria-hidden className="size-1.5 rounded-full bg-action" />}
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

function LogoBar() {
  const logo = useBroadcastStore((s) => logoOf(s.draftTheme))
  if (!logo) return null
  const seeThrough = Math.round((1 - logo.opacity) * 100)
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
          onChange={(v) => updateOverlay(logo.id, { opacity: 1 - v / 100 }, false)}
        />
        <SliderRow
          label="Size"
          value={logo.w}
          min={60}
          max={600}
          unit=" px"
          onStart={step}
          onChange={(w) => {
            const h = Math.round((logo.h / logo.w) * w)
            updateOverlay(logo.id, { w: Math.round(w), h }, false)
          }}
        />
      </StudioPopover>
      <ToolButton
        label="Flip"
        icon={FlipHorizontal2Icon}
        pressed={!!logo.flip}
        onClick={() => updateOverlay(logo.id, { flip: !logo.flip })}
      >
        Flip
      </ToolButton>
      <StudioMenu
        onOpenChange={menuOpen}
        trigger={<ToolButton label="Position" icon={MoveIcon} />}
        spec={() => {
          const t = draft()
          if (!t) return []
          return CORNERS.map((c) => ({
            label: c.label,
            onSelect: () => {
              const [x, y] = c.at(t, logo.w, logo.h)
              updateOverlay(logo.id, { x, y })
            },
          }))
        }}
      />
      <LayerMenu
        layer={logo.id}
        extra={[{ label: "Remove logo", hint: "Del", onSelect: () => removeOverlay(logo.id) }]}
      />
    </FloatingBar>
  )
}

function LabelBar() {
  const label = useBroadcastStore((s) => s.draftTheme?.label)
  if (!label) return null
  return (
    <FloatingBar label="Label tools">
      <input
        aria-label="Label text"
        value={label.text}
        maxLength={120}
        onFocus={step}
        onChange={(e) => setLabel({ text: e.target.value }, false)}
        className="h-10 w-48 rounded-full border border-control-line bg-inset px-4 text-[14px] text-text outline-none focus-visible:shadow-focus"
      />
      <Stepper
        label="Label size"
        value={label.fontSize}
        step={2}
        min={12}
        max={160}
        onChange={(fontSize) => setLabel({ fontSize })}
      />
      <span className="px-1 text-[13px] text-text-3" aria-hidden>
        pt
      </span>
      <BarDivider />
      <ColourButton
        label="Label colour"
        value={label.color}
        onChange={colourEdit((color) => setLabel({ color }, false))}
      />
      <ToolButton
        label="Bold"
        icon={BoldIcon}
        pressed={label.fontWeight >= 600}
        onClick={() => setLabel({ fontWeight: label.fontWeight >= 600 ? 400 : 600 })}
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
                    Math.round(label.fontSize * 1.25),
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
      className="pointer-events-auto flex h-14 items-center gap-2 rounded-full bg-control py-1.5 pr-1.5 pl-5 shadow-lifted"
    >
      <span className="text-[14px] text-text">
        Previewing · <span className="font-semibold">{trial.name}</span>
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
          className="ml-1 flex rounded-full bg-inset p-1"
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
                "h-9 rounded-full px-3.5 text-[13px] font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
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
