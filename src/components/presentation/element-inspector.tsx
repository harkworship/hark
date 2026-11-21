import { useRef } from "react"
import {
  BoldIcon,
  ItalicIcon,
  UnderlineIcon,
  AlignLeftIcon,
  AlignCenterIcon,
  AlignRightIcon,
  AlignJustifyIcon,
  ChevronsUpIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  ChevronsDownIcon,
  Trash2Icon,
  ImageIcon,
  FilmIcon,
  RotateCcwIcon,
  PlayIcon,
} from "lucide-react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ColorPickerWithOpacity } from "@/components/ui/color-picker"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Field, ShadowControls, GradientEditor } from "@/components/ui/style-controls"
import { hasRichText } from "@/lib/rich-text"
import { usePresentationStore } from "@/stores/presentation-store"
import { useFonts } from "@/hooks/use-fonts"
import { defaultGradient } from "@/lib/slide-style"
import { pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { cn } from "@/lib/utils"
import type { SlideElement, TextElement, ImageElement, VideoElement, ShapeElement } from "@/types"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import { DEFAULT_TRANSITION } from "@/types/transition"
import type { ElementAnimation } from "@/types/presentation"

const FONT_WEIGHTS = [300, 400, 500, 600, 700, 800, 900]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-border px-3 py-3">
      <h4 className="text-xs font-semibold">{title}</h4>
      {children}
    </div>
  )
}

function num(v: string, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function ElementInspector() {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const slide = draft?.slides.find((s) => s.id === activeSlideId) ?? null
  // In master mode the selection and inspector work on the master's elements.
  const elements = masterMode ? (draft?.master.elements ?? []) : (slide?.elements ?? [])
  const selected = elements.filter((e) => selectedIds.includes(e.id))
  const hasBuilds = elements.some((e) => e.animation && e.animation.type !== "none")
  const store = usePresentationStore.getState()

  if (!draft) return <div className="w-full bg-card" />

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border bg-card">
      <Tabs defaultValue="design" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 border-b border-border px-2 pt-2">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="design">Design</TabsTrigger>
            <TabsTrigger value="animation">Animation</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="design" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          {selected.length === 1 ? (
            <ElementProps el={selected[0]} />
          ) : selected.length > 1 ? (
            <Section title={`${selected.length} selected`}>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                onClick={() => store.deleteSelected()}
              >
                <Trash2Icon className="size-3.5" /> Delete
              </Button>
            </Section>
          ) : masterMode ? (
            <>
              <BackgroundProps />
              <MasterDefaultsProps />
            </>
          ) : (
            <BackgroundProps />
          )}
        </TabsContent>

        <TabsContent value="animation" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          {hasBuilds && (
            <div className="border-b border-border px-3 py-3">
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-full gap-1.5 text-xs"
                onClick={() => store.previewBuilds()}
              >
                <PlayIcon className="size-3.5" /> Preview builds
              </Button>
            </div>
          )}
          {selected.length === 1 && <ElementAnimationProps el={selected[0]} />}
          <TransitionProps />
        </TabsContent>
      </Tabs>
    </div>
  )
}

/**
 * Slide or master transition. In master mode it edits the deck-wide default. On
 * a slide it sets an override, and slides without one use the master or global
 * transition.
 */
function TransitionProps() {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const store = usePresentationStore.getState()
  if (!draft) return null
  const slide = draft.slides.find((s) => s.id === activeSlideId) ?? null
  const value =
    (masterMode ? draft.master.transition : slide?.transition) ??
    draft.master.transition ??
    DEFAULT_TRANSITION
  return (
    <Section title={masterMode ? "Master transition" : "Slide transition"}>
      <p className="-mt-1 text-[11px] text-muted-foreground">
        {masterMode
          ? "Plays when switching to a slide in this deck."
          : "Overrides the master for this slide."}
      </p>
      <TransitionFields value={value} onChange={(patch) => store.updateTransition(patch)} />
    </Section>
  )
}

const ANIMATION_EFFECTS: { value: ElementAnimation["type"]; label: string }[] = [
  { value: "none", label: "None" },
  { value: "fade", label: "Fade in" },
  { value: "fly", label: "Fly in" },
  { value: "zoom", label: "Zoom in" },
  { value: "wipe", label: "Wipe" },
  { value: "pop", label: "Pop" },
]

const DEFAULT_ELEMENT_ANIMATION: ElementAnimation = {
  type: "fade",
  durationMs: 500,
  delayMs: 0,
  direction: "up",
  order: 0,
}

/**
 * Entrance build for the selected element. It plays after the slide transition
 * when the slide goes on air. Lower orders go first, staggered.
 */
function ElementAnimationProps({ el }: { el: SlideElement }) {
  const store = usePresentationStore.getState()
  const a = el.animation
  const set = (patch: Partial<ElementAnimation>) =>
    store.updateElement(el.id, {
      animation: { ...(a ?? DEFAULT_ELEMENT_ANIMATION), ...patch },
    })

  return (
    <Section title="Entrance">
      <Field label="Effect">
        <Select
          value={a?.type ?? "none"}
          onValueChange={(v) => set({ type: v as ElementAnimation["type"] })}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ANIMATION_EFFECTS.map((o) => (
              <SelectItem key={o.value} value={o.value} className="text-xs">
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {a && a.type !== "none" && (
        <>
          <Field label="Start">
            <Select
              value={a.trigger ?? "auto"}
              onValueChange={(v) => set({ trigger: v as ElementAnimation["trigger"] })}
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto" className="text-xs">
                  With slide (auto)
                </SelectItem>
                <SelectItem value="click" className="text-xs">
                  On click (Page Down)
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label={`Duration: ${a.durationMs}ms`}>
            <Slider
              min={100}
              max={2000}
              step={50}
              value={[a.durationMs]}
              onValueChange={([v]) => set({ durationMs: v })}
            />
          </Field>
          <Field label={`Delay: ${a.delayMs}ms`}>
            <Slider
              min={0}
              max={3000}
              step={50}
              value={[a.delayMs]}
              onValueChange={([v]) => set({ delayMs: v })}
            />
          </Field>
          {(a.type === "fly" || a.type === "wipe") && (
            <Field label="Direction">
              <Select
                value={a.direction ?? "up"}
                onValueChange={(v) => set({ direction: v as ElementAnimation["direction"] })}
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="up" className="text-xs">
                    Up
                  </SelectItem>
                  <SelectItem value="down" className="text-xs">
                    Down
                  </SelectItem>
                  <SelectItem value="left" className="text-xs">
                    Left
                  </SelectItem>
                  <SelectItem value="right" className="text-xs">
                    Right
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Order">
            <Input
              type="number"
              className="h-7 text-xs"
              value={a.order ?? 0}
              onChange={(e) => set({ order: num(e.target.value, a.order ?? 0) })}
            />
          </Field>
          {el.type === "text" && (
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-muted-foreground">
                Build by paragraph
              </label>
              <input
                type="checkbox"
                checked={a.byParagraph ?? false}
                onChange={(e) => set({ byParagraph: e.target.checked })}
                className="h-4 w-4 rounded border-input accent-primary"
              />
            </div>
          )}
        </>
      )}
      <p className="-mt-1 text-[11px] text-muted-foreground">
        Plays when this slide comes on air, after the slide transition.
      </p>
    </Section>
  )
}

/**
 * Default text and shape styles for the master. The theme designer shows them
 * in master mode when nothing is selected. New text boxes and shapes inherit
 * them.
 */
function MasterDefaultsProps() {
  const draft = usePresentationStore((s) => s.draft)
  const fonts = useFonts()
  const store = usePresentationStore.getState()
  if (!draft) return null
  const td = draft.master.textDefaults
  const sd = draft.master.shapeDefaults
  const setText = (patch: Partial<TextElement>) => store.updateMasterTextDefaults(patch)
  const setShape = (patch: Partial<ShapeElement>) => store.updateMasterShapeDefaults(patch)
  const align = td.align ?? "center"
  const aligns = [
    { v: "left", Icon: AlignLeftIcon },
    { v: "center", Icon: AlignCenterIcon },
    { v: "right", Icon: AlignRightIcon },
    { v: "justify", Icon: AlignJustifyIcon },
  ] as const

  return (
    <>
      <Section title="Default text style">
        <p className="-mt-1 text-[11px] text-muted-foreground">New text boxes inherit these.</p>
        <Field label="Font">
          <Select
            value={td.fontFamily ?? "Inter, sans-serif"}
            onValueChange={(v) => setText({ fontFamily: v })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {td.fontFamily && !fonts.includes(td.fontFamily) && (
                <SelectItem value={td.fontFamily} className="text-xs">
                  {td.fontFamily.split(",")[0]}
                </SelectItem>
              )}
              {fonts.map((f) => (
                <SelectItem key={f} value={f} className="text-xs" style={{ fontFamily: f }}>
                  {f.split(",")[0]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Size">
            <Input
              type="number"
              className="h-7 text-xs"
              value={td.fontSize ?? 72}
              onChange={(e) => setText({ fontSize: num(e.target.value, td.fontSize ?? 72) })}
            />
          </Field>
          <Field label="Weight">
            <Select
              value={String(td.fontWeight ?? 600)}
              onValueChange={(v) => setText({ fontWeight: Number(v) })}
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FONT_WEIGHTS.map((w) => (
                  <SelectItem key={w} value={String(w)} className="text-xs">
                    {w}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field label="Color">
          <ColorPickerWithOpacity
            value={td.color ?? "#ffffff"}
            onChange={(v) => setText({ color: v })}
          />
        </Field>
        <Field label="Align">
          <div className="flex gap-1">
            {aligns.map(({ v, Icon }) => (
              <Button
                key={v}
                variant={align === v ? "default" : "outline"}
                size="icon-xs"
                onClick={() => setText({ align: v })}
              >
                <Icon className="size-3.5" />
              </Button>
            ))}
          </div>
        </Field>
      </Section>

      <Section title="Default shape style">
        <p className="-mt-1 text-[11px] text-muted-foreground">New shapes inherit these.</p>
        <Field label="Fill">
          <ColorPickerWithOpacity
            value={sd.fill ?? "#38d6ff"}
            onChange={(v) => setShape({ fill: v })}
          />
        </Field>
        <Field label="Stroke">
          <ColorPickerWithOpacity
            value={sd.stroke ?? "#38d6ff"}
            onChange={(v) => setShape({ stroke: v })}
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Stroke width">
            <Input
              type="number"
              className="h-7 text-xs"
              value={sd.strokeWidth ?? 0}
              onChange={(e) => setShape({ strokeWidth: num(e.target.value, sd.strokeWidth ?? 0) })}
            />
          </Field>
          <Field label="Corner radius">
            <Input
              type="number"
              className="h-7 text-xs"
              value={sd.radius ?? 12}
              onChange={(e) => setShape({ radius: num(e.target.value, sd.radius ?? 12) })}
            />
          </Field>
        </div>
      </Section>
    </>
  )
}

function ElementProps({ el }: { el: SlideElement }) {
  const store = usePresentationStore.getState()
  const set = (patch: Partial<SlideElement>) => store.updateElement(el.id, patch)

  return (
    <>
      <Section title="Arrange">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-xs"
            title="To front"
            onClick={() => store.reorderElement(el.id, "front")}
          >
            <ChevronsUpIcon className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon-xs"
            title="Forward"
            onClick={() => store.reorderElement(el.id, "forward")}
          >
            <ChevronUpIcon className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon-xs"
            title="Backward"
            onClick={() => store.reorderElement(el.id, "backward")}
          >
            <ChevronDownIcon className="size-3.5" />
          </Button>
          <Button
            variant="outline"
            size="icon-xs"
            title="To back"
            onClick={() => store.reorderElement(el.id, "back")}
          >
            <ChevronsDownIcon className="size-3.5" />
          </Button>
          <div className="flex-1" />
          <Button
            variant="outline"
            size="icon-xs"
            title="Delete"
            onClick={() => store.deleteSelected()}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="X">
            <Input
              type="number"
              className="h-7 text-xs"
              value={Math.round(el.x)}
              onChange={(e) => set({ x: num(e.target.value, el.x) })}
            />
          </Field>
          <Field label="Y">
            <Input
              type="number"
              className="h-7 text-xs"
              value={Math.round(el.y)}
              onChange={(e) => set({ y: num(e.target.value, el.y) })}
            />
          </Field>
          <Field label="W">
            <Input
              type="number"
              className="h-7 text-xs"
              value={Math.round(el.w)}
              onChange={(e) => set({ w: num(e.target.value, el.w) })}
            />
          </Field>
          <Field label="H">
            <Input
              type="number"
              className="h-7 text-xs"
              value={Math.round(el.h)}
              onChange={(e) => set({ h: num(e.target.value, el.h) })}
            />
          </Field>
        </div>
        <Field label={`Rotation ${Math.round(el.rotation)}°`}>
          <Slider
            min={0}
            max={360}
            step={1}
            value={[el.rotation]}
            onValueChange={([v]) => set({ rotation: v })}
          />
        </Field>
        <Field label={`Opacity ${Math.round(el.opacity * 100)}%`}>
          <Slider
            min={0}
            max={100}
            step={1}
            value={[el.opacity * 100]}
            onValueChange={([v]) => set({ opacity: v / 100 })}
          />
        </Field>
      </Section>

      {el.type === "text" && <TextProps el={el} />}
      {el.type === "image" && <ImageProps el={el} />}
      {el.type === "video" && <VideoProps el={el} />}
      {el.type === "shape" && <ShapeProps el={el} />}
    </>
  )
}

function TextProps({ el }: { el: TextElement }) {
  const store = usePresentationStore.getState()
  const fonts = useFonts()
  const set = (patch: Partial<TextElement>) => store.updateElement(el.id, patch)
  const aligns = [
    { v: "left", Icon: AlignLeftIcon },
    { v: "center", Icon: AlignCenterIcon },
    { v: "right", Icon: AlignRightIcon },
    { v: "justify", Icon: AlignJustifyIcon },
  ] as const

  return (
    <Section title="Text">
      {hasRichText(el) ? (
        <p className="rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground">
          Styled text. Double-click it on the slide to edit. The controls below restyle the whole
          box. Editing inline keeps per-word styling.
        </p>
      ) : (
        <textarea
          value={el.text}
          onChange={(e) => set({ text: e.target.value })}
          rows={3}
          className="w-full rounded-md border border-input bg-background p-2 text-xs"
        />
      )}
      <Field label="Font">
        <Select value={el.fontFamily} onValueChange={(v) => set({ fontFamily: v })}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {/* The current font may be a system font not in the list yet. */}
            {!fonts.includes(el.fontFamily) && (
              <SelectItem value={el.fontFamily} className="text-xs">
                {el.fontFamily.split(",")[0]}
              </SelectItem>
            )}
            {fonts.map((f) => (
              <SelectItem key={f} value={f} className="text-xs" style={{ fontFamily: f }}>
                {f.split(",")[0]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={`Size ${el.fontSize}`}>
          <Input
            type="number"
            className="h-7 text-xs"
            value={el.fontSize}
            onChange={(e) => set({ fontSize: num(e.target.value, el.fontSize) })}
          />
        </Field>
        <Field label="Weight">
          <Select
            value={String(el.fontWeight)}
            onValueChange={(v) => set({ fontWeight: Number(v) })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FONT_WEIGHTS.map((w) => (
                <SelectItem key={w} value={String(w)} className="text-xs">
                  {w}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="flex items-center gap-1">
        <Button
          variant={el.fontWeight >= 700 ? "secondary" : "outline"}
          size="icon-xs"
          title="Bold"
          onClick={() => set({ fontWeight: el.fontWeight >= 700 ? 400 : 700 })}
        >
          <BoldIcon className="size-3.5" />
        </Button>
        <Button
          variant={el.italic ? "secondary" : "outline"}
          size="icon-xs"
          title="Italic"
          onClick={() => set({ italic: !el.italic })}
        >
          <ItalicIcon className="size-3.5" />
        </Button>
        <Button
          variant={el.underline ? "secondary" : "outline"}
          size="icon-xs"
          title="Underline"
          onClick={() => set({ underline: !el.underline })}
        >
          <UnderlineIcon className="size-3.5" />
        </Button>
        <div className="mx-1 h-4 w-px bg-border" />
        {aligns.map(({ v, Icon }) => (
          <Button
            key={v}
            variant={el.align === v ? "secondary" : "outline"}
            size="icon-xs"
            title={v}
            onClick={() => set({ align: v })}
          >
            <Icon className="size-3.5" />
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Vertical align">
          <Select
            value={el.vAlign}
            onValueChange={(v) => set({ vAlign: v as TextElement["vAlign"] })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="top" className="text-xs">
                Top
              </SelectItem>
              <SelectItem value="middle" className="text-xs">
                Middle
              </SelectItem>
              <SelectItem value="bottom" className="text-xs">
                Bottom
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="List">
          <Select
            value={el.list ?? "none"}
            onValueChange={(v) => set({ list: v as TextElement["list"] })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none" className="text-xs">
                None
              </SelectItem>
              <SelectItem value="bullet" className="text-xs">
                Bullets
              </SelectItem>
              <SelectItem value="number" className="text-xs">
                Numbered
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field label="Color">
        <ColorPickerWithOpacity value={el.color} onChange={(v) => set({ color: v })} />
      </Field>
      <Field label={`Line height ${el.lineHeight.toFixed(2)}`}>
        <Slider
          min={0.5}
          max={3}
          step={0.05}
          value={[el.lineHeight]}
          onValueChange={([v]) => set({ lineHeight: v })}
        />
      </Field>
      <Field label={`Letter spacing ${el.letterSpacing}`}>
        <Slider
          min={-5}
          max={40}
          step={0.5}
          value={[el.letterSpacing]}
          onValueChange={([v]) => set({ letterSpacing: v })}
        />
      </Field>
      <ShadowControls shadow={el.shadow ?? null} onChange={(s) => set({ shadow: s })} />

      <label className="flex items-center gap-2 text-xs font-medium">
        <input
          type="checkbox"
          checked={!!el.outline}
          onChange={(e) =>
            set({ outline: e.target.checked ? { color: "#000000", width: 4 } : null })
          }
        />
        Outline
      </label>
      {el.outline && (
        <>
          <ColorPickerWithOpacity
            value={el.outline.color}
            onChange={(v) => set({ outline: { color: v, width: el.outline?.width ?? 4 } })}
          />
          <Field label={`Outline width ${el.outline.width}`}>
            <Slider
              min={0.5}
              max={20}
              step={0.5}
              value={[el.outline.width]}
              onValueChange={([v]) =>
                set({ outline: { color: el.outline?.color ?? "#000000", width: v } })
              }
            />
          </Field>
        </>
      )}
    </Section>
  )
}

function ImageProps({ el }: { el: ImageElement }) {
  const store = usePresentationStore.getState()
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <Section title="Image">
      <Field label="Fit">
        <Select
          value={el.fit}
          onValueChange={(v) => store.updateElement(el.id, { fit: v as ImageElement["fit"] })}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="contain" className="text-xs">
              Contain
            </SelectItem>
            <SelectItem value="cover" className="text-xs">
              Cover
            </SelectItem>
            <SelectItem value="stretch" className="text-xs">
              Stretch
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Button
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 text-xs"
        onClick={() => fileRef.current?.click()}
      >
        <ImageIcon className="size-3.5" /> Replace image
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => store.updateElement(el.id, { src: String(reader.result) })
          reader.readAsDataURL(file)
        }}
      />
    </Section>
  )
}

function VideoProps({ el }: { el: VideoElement }) {
  const store = usePresentationStore.getState()
  return (
    <Section title="Video">
      <Field label="Fit">
        <Select
          value={el.fit}
          onValueChange={(v) => store.updateElement(el.id, { fit: v as VideoElement["fit"] })}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="contain" className="text-xs">
              Contain
            </SelectItem>
            <SelectItem value="cover" className="text-xs">
              Cover
            </SelectItem>
            <SelectItem value="stretch" className="text-xs">
              Stretch
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field label="Loop">
        <input
          type="checkbox"
          checked={el.loop}
          onChange={(e) => store.updateElement(el.id, { loop: e.target.checked })}
          className="h-4 w-4 rounded border-input accent-primary"
        />
      </Field>
      <Field label="Mute">
        <input
          type="checkbox"
          checked={el.mute}
          onChange={(e) => store.updateElement(el.id, { mute: e.target.checked })}
          className="h-4 w-4 rounded border-input accent-primary"
        />
      </Field>
      <Button
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 text-xs"
        onClick={() => {
          void (async () => {
            const path = await pickThemeBackgroundVideo()
            if (path) store.updateElement(el.id, { path, src: convertFileSrc(path) })
          })()
        }}
      >
        <FilmIcon className="size-3.5" /> Replace video
      </Button>
    </Section>
  )
}

function ShapeProps({ el }: { el: ShapeElement }) {
  const store = usePresentationStore.getState()
  const set = (patch: Partial<ShapeElement>) => store.updateElement(el.id, patch)
  const isLine = el.shape === "line"
  const start = el.startAngle ?? 0
  const end = el.endAngle ?? 360
  return (
    <Section title="Shape">
      <Field label="Type">
        <Select value={el.shape} onValueChange={(v) => set({ shape: v as ShapeElement["shape"] })}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="rect" className="text-xs">
              Rectangle
            </SelectItem>
            <SelectItem value="ellipse" className="text-xs">
              Ellipse / Pie
            </SelectItem>
            <SelectItem value="line" className="text-xs">
              Line
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>

      {!isLine && (
        <>
          <Field label="Fill">
            <Select
              value={el.fillType ?? "solid"}
              onValueChange={(v) =>
                v === "gradient"
                  ? set({
                      fillType: "gradient",
                      fillGradient: el.fillGradient ?? defaultGradient(),
                    })
                  : set({ fillType: "solid" })
              }
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="solid" className="text-xs">
                  Solid
                </SelectItem>
                <SelectItem value="gradient" className="text-xs">
                  Gradient
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {(el.fillType ?? "solid") === "gradient" ? (
            <GradientEditor
              value={el.fillGradient ?? defaultGradient()}
              onChange={(g) => set({ fillGradient: g })}
            />
          ) : (
            <ColorPickerWithOpacity value={el.fill} onChange={(v) => set({ fill: v })} />
          )}
        </>
      )}
      <Field label={isLine ? "Line color" : "Stroke"}>
        <ColorPickerWithOpacity value={el.stroke} onChange={(v) => set({ stroke: v })} />
      </Field>
      <Field label={`${isLine ? "Thickness" : "Stroke width"} ${el.strokeWidth}`}>
        <Slider
          min={0}
          max={80}
          step={1}
          value={[el.strokeWidth]}
          onValueChange={([v]) => set({ strokeWidth: v })}
        />
      </Field>

      {el.shape === "rect" && (
        <Field label={`Corner radius ${el.radius}`}>
          <Slider
            min={0}
            max={400}
            step={1}
            value={[el.radius]}
            onValueChange={([v]) => set({ radius: v })}
          />
        </Field>
      )}

      {isLine && (
        <Field label="Line cap">
          <Select
            value={el.lineCap ?? "round"}
            onValueChange={(v) => set({ lineCap: v as ShapeElement["lineCap"] })}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="round" className="text-xs">
                Round
              </SelectItem>
              <SelectItem value="butt" className="text-xs">
                Flat
              </SelectItem>
              <SelectItem value="square" className="text-xs">
                Square
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
      )}

      {el.shape === "ellipse" && (
        <>
          <Field label={`Start angle ${start}°`}>
            <Slider
              min={0}
              max={360}
              step={1}
              value={[start]}
              onValueChange={([v]) => set({ startAngle: v })}
            />
          </Field>
          <Field label={`End angle ${end}°`}>
            <Slider
              min={0}
              max={360}
              step={1}
              value={[end]}
              onValueChange={([v]) => set({ endAngle: v })}
            />
          </Field>
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              className="h-6 flex-1 text-[0.625rem]"
              onClick={() => set({ startAngle: 0, endAngle: 360 })}
            >
              Full
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-6 flex-1 text-[0.625rem]"
              onClick={() => set({ startAngle: 180, endAngle: 360 })}
            >
              Top ½
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-6 flex-1 text-[0.625rem]"
              onClick={() => set({ startAngle: 0, endAngle: 180 })}
            >
              Bottom ½
            </Button>
          </div>
        </>
      )}

      <ShadowControls shadow={el.shadow ?? null} onChange={(s) => set({ shadow: s })} />
    </Section>
  )
}

function BackgroundProps() {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const slide = draft?.slides.find((s) => s.id === activeSlideId) ?? null
  const store = usePresentationStore.getState()
  const fileRef = useRef<HTMLInputElement>(null)
  const bg = masterMode ? draft?.master.background : slide?.background
  if (!draft || !bg) return null
  const setBg = (path: string, value: unknown) => store.updateSlideBackgroundNested(path, value)

  const changeType = (v: string) => {
    // Create the whole sub-object so the renderer never sees a partial one.
    if (v === "gradient" && !bg.gradient) setBg("gradient", defaultGradient())
    if (v === "video" && !bg.video) setBg("video", { fit: "cover", loop: true, mute: true })
    setBg("type", v)
  }

  return (
    <Section title={masterMode ? "Master background" : "Slide background"}>
      <Field label="Type">
        <Select value={bg.type} onValueChange={changeType}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="solid" className="text-xs">
              Solid
            </SelectItem>
            <SelectItem value="gradient" className="text-xs">
              Gradient
            </SelectItem>
            <SelectItem value="image" className="text-xs">
              Image
            </SelectItem>
            <SelectItem value="video" className="text-xs">
              Video
            </SelectItem>
            <SelectItem value="none" className="text-xs">
              None
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>

      {bg.type === "solid" && (
        <Field label="Color">
          <ColorPickerWithOpacity value={bg.color} onChange={(v) => setBg("color", v)} />
        </Field>
      )}

      {bg.type === "gradient" && (
        <GradientEditor
          value={bg.gradient ?? defaultGradient()}
          onChange={(g) => setBg("gradient", g)}
        />
      )}

      {bg.type === "image" && (
        <>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={() => fileRef.current?.click()}
          >
            <ImageIcon className="size-3.5" /> Choose image
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              const reader = new FileReader()
              reader.onload = () => {
                setBg("image", { src: String(reader.result), fit: bg.image?.fit ?? "cover" })
              }
              reader.readAsDataURL(file)
            }}
          />
          {bg.image && (
            <Field label="Fit">
              <Select value={bg.image.fit} onValueChange={(v) => setBg("image.fit", v)}>
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cover" className={cn("text-xs")}>
                    Cover
                  </SelectItem>
                  <SelectItem value="contain" className="text-xs">
                    Contain
                  </SelectItem>
                  <SelectItem value="stretch" className="text-xs">
                    Stretch
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
        </>
      )}

      {bg.type === "video" && (
        <>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={() => {
              void (async () => {
                const path = await pickThemeBackgroundVideo()
                if (path) setBg("video.path", path)
              })()
            }}
          >
            <ImageIcon className="size-3.5" /> {bg.video?.path ? "Change video" : "Choose video"}
          </Button>
          <p className="truncate text-[0.625rem] text-muted-foreground">
            {bg.video?.path ? bg.video.path.replace(/.*[\\/]/, "") : "No video selected"}
          </p>
          {bg.video && (
            <>
              <Field label="Fit">
                <Select value={bg.video.fit} onValueChange={(v) => setBg("video.fit", v)}>
                  <SelectTrigger className="h-7 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cover" className="text-xs">
                      Cover
                    </SelectItem>
                    <SelectItem value="contain" className="text-xs">
                      Contain
                    </SelectItem>
                    <SelectItem value="stretch" className="text-xs">
                      Stretch
                    </SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Loop">
                <input
                  type="checkbox"
                  checked={bg.video.loop}
                  onChange={(e) => setBg("video.loop", e.target.checked)}
                  className="h-4 w-4 rounded border-input accent-primary"
                />
              </Field>
              <Field label="Mute">
                <input
                  type="checkbox"
                  checked={bg.video.mute}
                  onChange={(e) => setBg("video.mute", e.target.checked)}
                  className="h-4 w-4 rounded border-input accent-primary"
                />
              </Field>
            </>
          )}
        </>
      )}

      {/* Background motion only plays on the live output. */}
      {(bg.type === "image" || bg.type === "gradient" || bg.type === "video") && (
        <>
          <Field label="Motion">
            <Select
              value={bg.motion?.type ?? "none"}
              onValueChange={(v) =>
                setBg("motion", {
                  type: v,
                  durationMs: bg.motion?.durationMs ?? 20000,
                  intensity: bg.motion?.intensity ?? 6,
                })
              }
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-xs">
                  None
                </SelectItem>
                <SelectItem value="kenburns" className="text-xs">
                  Ken Burns (zoom &amp; pan)
                </SelectItem>
                <SelectItem value="drift" className="text-xs">
                  Drift (sway)
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {bg.motion && bg.motion.type !== "none" && (
            <>
              <Field label={`Cycle: ${Math.round((bg.motion.durationMs ?? 20000) / 1000)}s`}>
                <Slider
                  min={5000}
                  max={60000}
                  step={1000}
                  value={[bg.motion.durationMs ?? 20000]}
                  onValueChange={([v]) => setBg("motion.durationMs", v)}
                />
              </Field>
              <Field label={`Strength: ${bg.motion.intensity ?? 6}`}>
                <Slider
                  min={1}
                  max={15}
                  step={1}
                  value={[bg.motion.intensity ?? 6]}
                  onValueChange={([v]) => setBg("motion.intensity", v)}
                />
              </Field>
            </>
          )}
        </>
      )}

      {/* Lets a slide with its own background go back to the master's. */}
      {!masterMode && (
        <Button
          variant="outline"
          size="sm"
          className="mt-1 h-7 gap-1.5 text-xs"
          onClick={() => store.resetSlideBackgroundToMaster()}
        >
          <RotateCcwIcon className="size-3.5" /> Reset to master
        </Button>
      )}
    </Section>
  )
}
