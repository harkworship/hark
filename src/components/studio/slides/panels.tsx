/**
 * The side panel's deep settings. Quick changes live on the toolbar. These
 * are the ones that need room: effects, photo looks, exact position, colour,
 * animation and the slide transition.
 */
import { mediaUrl } from "@/lib/media-ref"
import { useState } from "react"
import { motion } from "motion/react"
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  BanIcon,
  BlendIcon,
  BringToFrontIcon,
  ChevronsRightIcon,
  LinkIcon,
  PlayIcon,
  SendToBackIcon,
  UnlinkIcon,
  ZoomInIcon,
  SparkleIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import type {
  ElementAnimation,
  ImageElement,
  Presentation,
  Slide,
  SlideGradient,
  SlideElement,
  TextEffectType,
  TextElement,
} from "@/types/presentation"
import type { TransitionSpec } from "@/types/transition"
import {
  DEFAULT_ADJUST,
  FILTER_NAMES,
  TEXT_EFFECTS,
  filterCss,
  frameRadius,
  textEffectStyle,
} from "@/lib/element-look"
import { buildVariants } from "@/lib/transition"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Chip, Helper, Section, SidePanel as PanelFrame } from "../shell"
import { NumberField, SliderRow, Stepper, SwitchRow, Tile } from "../fields"
import { ColourPicker, Swatch, type ColourStep } from "../colour-picker"
import { documentColours } from "../colour"
import { GradientEditor } from "../gradient-editor"
import { gradientFrom, withStops } from "../gradient"
import { normalizeDeg } from "../geometry"
import { act, liveText, patchSelected, refocusIfLost } from "./actions"
import { TRANSITION_PRESETS, alignItems, transitionName } from "./menus"
import { useActiveSlide, useCurrentElements, useOneStep, useSelected, useThemeMode } from "./hooks"
import { DefaultsPanel } from "../pres-theme/defaults-panel"
import { studioUi, useStudioUi, type ColourTarget, type SidePanel } from "./studio-ui"

const ps = () => usePresentationStore.getState()
const sliderStart = () => ps().snapshot()

const COLOUR_TITLES: Record<ColourTarget, string> = {
  text: "Text colour",
  fill: "Fill colour",
  stroke: "Border colour",
  background: "Background",
}

const TITLES: Record<SidePanel, string> = {
  effects: "Effects",
  filters: "Filters",
  adjust: "Adjust",
  frame: "Frame",
  position: "Position",
  colour: "Colour",
  animate: "Animate",
  transition: "Transition",
  defaults: "Default styles",
}

/** The open side panel, or nothing. */
export function StudioSidePanel() {
  const panel = useStudioUi((s) => s.panel)
  const target = useStudioUi((s) => s.colourTarget)
  const sel = useSelected()
  if (!panel) return null
  const close = () => {
    studioUi.openPanel(null)
    refocusIfLost()
  }
  const first = sel[0]
  const title =
    panel === "colour"
      ? target === "stroke" && first?.type === "shape" && first.shape === "line"
        ? "Line colour"
        : COLOUR_TITLES[target]
      : TITLES[panel]

  let body: React.ReactNode = null
  if (panel === "transition") body = <TransitionPanel />
  else if (panel === "defaults") body = <DefaultsPanel />
  else if (panel === "colour") body = <ColourPanel />
  else if (!first) body = <Helper>Pick something on the slide first.</Helper>
  else if (panel === "position") body = <PositionPanel sel={sel} />
  else if (panel === "animate") body = <AnimatePanel sel={sel} />
  else if (panel === "effects" && first.type === "text") body = <EffectsPanel el={first} />
  else if (panel === "filters" && first.type === "image") body = <FiltersPanel el={first} />
  else if (panel === "adjust" && first.type === "image") body = <AdjustPanel el={first} />
  else if (panel === "frame" && first.type === "image") body = <FramePanel el={first} />
  else body = <Helper>This setting isn't for the selected item.</Helper>

  return (
    <PanelFrame title={title} onClose={close}>
      {body}
    </PanelFrame>
  )
}

// Text effects

const EFFECT_COLOURS = ["#000000", "#ffffff", "#38d6ff", "#ffb020", "#ff6b4a", "#a58cff"]

function EffectsPanel({ el }: { el: TextElement }) {
  const effect = el.effect ?? { type: "none" as TextEffectType, intensity: 50 }
  const set = (type: TextEffectType) =>
    patchSelected((e) =>
      e.type === "text"
        ? {
            effect:
              type === "none" ? null : { type, intensity: effect.intensity, color: effect.color },
          }
        : null,
    )
  return (
    <>
      <Section title="Style">
        <div className="grid grid-cols-3 gap-3">
          {TEXT_EFFECTS.map((t) => (
            <Tile key={t.id} label={t.label} on={effect.type === t.id} onClick={() => set(t.id)}>
              <span
                aria-hidden
                className="font-display text-[34px] font-bold text-text"
                style={textEffectStyle(
                  t.id === "none" ? null : { type: t.id, intensity: 60 },
                  "#f5f5f5",
                  34,
                )}
              >
                Ag
              </span>
            </Tile>
          ))}
        </div>
      </Section>
      {effect.type !== "none" && (
        <>
          <SliderRow
            label="Intensity"
            value={effect.intensity}
            min={0}
            max={100}
            onStart={sliderStart}
            onChange={(intensity) =>
              patchSelected(
                (e) =>
                  e.type === "text" && e.effect ? { effect: { ...e.effect, intensity } } : null,
                false,
              )
            }
          />
          {effect.type !== "lift" && (
            <Section title="Effect colour">
              <div className="flex flex-wrap gap-2">
                <Chip
                  on={!effect.color}
                  onClick={() =>
                    patchSelected((e) =>
                      e.type === "text" && e.effect
                        ? { effect: { ...e.effect, color: undefined } }
                        : null,
                    )
                  }
                >
                  Auto
                </Chip>
                {EFFECT_COLOURS.map((c) => (
                  <Swatch
                    key={c}
                    colour={c}
                    on={effect.color === c}
                    onPick={(color) =>
                      patchSelected((e) =>
                        e.type === "text" && e.effect ? { effect: { ...e.effect, color } } : null,
                      )
                    }
                  />
                ))}
              </div>
            </Section>
          )}
        </>
      )}
      <Helper>Effects show on the projector exactly as they show here.</Helper>
    </>
  )
}

// Photo looks

const onImage =
  (fn: (e: ImageElement) => Partial<ImageElement>) =>
  (e: SlideElement): Partial<SlideElement> | null =>
    e.type === "image" ? fn(e) : null

function Thumb({ el, filter, radius }: { el: ImageElement; filter?: string; radius?: string }) {
  return (
    <img
      src={mediaUrl(el.src)}
      alt=""
      draggable={false}
      className="size-full object-cover"
      style={{ filter: filter || undefined, borderRadius: radius }}
    />
  )
}

function FiltersPanel({ el }: { el: ImageElement }) {
  const f = el.filter ?? { type: "none" as const, strength: 100 }
  const adjust = el.adjust ?? DEFAULT_ADJUST
  return (
    <>
      <Section
        title="Looks"
        action={
          <Button
            variant="ghost"
            size="xs"
            onClick={() => ps().updateElement(el.id, { filter: null })}
            disabled={f.type === "none"}
          >
            Reset
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-3">
          {FILTER_NAMES.map((n) => (
            <Tile
              key={n.id}
              label={n.label}
              on={f.type === n.id}
              onClick={() =>
                patchSelected(
                  onImage((e) => ({
                    filter:
                      n.id === "none" ? null : { type: n.id, strength: e.filter?.strength ?? 100 },
                  })),
                )
              }
            >
              <Thumb el={el} filter={filterCss(n.id, 100)} />
            </Tile>
          ))}
        </div>
      </Section>
      {f.type !== "none" && (
        <SliderRow
          label="Strength"
          value={f.strength}
          min={0}
          max={100}
          onStart={sliderStart}
          onChange={(strength) =>
            patchSelected(
              onImage((e) => (e.filter ? { filter: { ...e.filter, strength } } : {})),
              false,
            )
          }
        />
      )}
      <Helper>Changes this photo only.</Helper>
      <Section title="Quick fixes">
        <AdjustSlider label="Brightness" k="brightness" adjust={adjust} min={-100} />
        <AdjustSlider label="Contrast" k="contrast" adjust={adjust} min={-100} />
      </Section>
    </>
  )
}

function AdjustSlider({
  label,
  k,
  adjust,
  min,
}: {
  label: string
  k: keyof typeof DEFAULT_ADJUST
  adjust: typeof DEFAULT_ADJUST
  min: number
}) {
  return (
    <SliderRow
      label={label}
      value={adjust[k]}
      min={min}
      max={100}
      centre={min < 0 ? 0 : undefined}
      onStart={sliderStart}
      onChange={(v) =>
        patchSelected(
          onImage((e) => ({ adjust: { ...(e.adjust ?? DEFAULT_ADJUST), [k]: v } })),
          false,
        )
      }
    />
  )
}

function AdjustPanel({ el }: { el: ImageElement }) {
  const adjust = el.adjust ?? DEFAULT_ADJUST
  const changed = Object.values(adjust).some((v) => v !== 0)
  return (
    <Section
      title="Light and focus"
      action={
        <Button
          variant="ghost"
          size="xs"
          disabled={!changed}
          onClick={() => patchSelected(onImage(() => ({ adjust: null })))}
        >
          Reset
        </Button>
      }
    >
      <AdjustSlider label="Brightness" k="brightness" adjust={adjust} min={-100} />
      <AdjustSlider label="Contrast" k="contrast" adjust={adjust} min={-100} />
      <AdjustSlider label="Blur" k="blur" adjust={adjust} min={0} />
      <AdjustSlider label="Vignette" k="vignette" adjust={adjust} min={0} />
      <Helper>Changes this photo only.</Helper>
    </Section>
  )
}

const FRAMES: { id: NonNullable<ImageElement["frame"]>; label: string }[] = [
  { id: "none", label: "None" },
  { id: "circle", label: "Circle" },
  { id: "rounded", label: "Rounded" },
  { id: "arch", label: "Arch" },
]

function FramePanel({ el }: { el: ImageElement }) {
  const cur = el.frame ?? "none"
  return (
    <Section title="Shape">
      <div className="grid grid-cols-2 gap-3">
        {FRAMES.map((f) => (
          <Tile
            key={f.id}
            label={f.label}
            on={cur === f.id}
            onClick={() => patchSelected(onImage(() => ({ frame: f.id })))}
          >
            <span
              className="block size-[78%] overflow-hidden"
              style={{ borderRadius: frameRadius(f.id) }}
            >
              <Thumb el={el} />
            </span>
          </Tile>
        ))}
      </div>
      <Helper>
        A circle on a wide photo becomes an oval. Crop it square first for a true circle.
      </Helper>
    </Section>
  )
}

// Position

function PositionPanel({ sel }: { sel: SlideElement[] }) {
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

// Colour

function deckColours(d: Presentation | null): string[] {
  if (!d) return []
  const out: (string | undefined)[] = []
  const walk = (els: SlideElement[]) => {
    for (const e of els) {
      if (e.type === "text") {
        out.push(e.color)
        for (const p of e.paragraphs ?? []) for (const r of p.runs) out.push(r.color)
      } else if (e.type === "shape") out.push(e.fill, e.stroke)
    }
  }
  out.push(d.master.background.color)
  walk(d.master.elements)
  for (const s of d.slides) {
    out.push(s.background.type === "solid" ? s.background.color : undefined)
    walk(s.elements)
  }
  return documentColours(out)
}

function ColourPanel() {
  const target = useStudioUi((s) => s.colourTarget)
  const sel = useSelected()
  const masterBg = usePresentationStore((s) => s.draft?.master.background)
  const slide = useActiveSlide()
  const masterMode = usePresentationStore((s) => s.masterMode)
  // While a box is open the picker starts on the typed selection's colour,
  // as the toolbar's dot shows it.
  const typed = useStudioUi((s) => (s.editingTextId ? s.inline?.color : null))
  // A background stays the same thing to edit whatever is selected on it.
  const scope = [
    masterMode ? "master" : slide?.id,
    target,
    ...(target === "background" ? [] : sel.map((e) => e.id)),
  ].join(" ")
  const step = useOneStep(scope)
  const [docColours] = useState(() => deckColours(usePresentationStore.getState().draft))

  const bg = masterMode ? masterBg : slide?.background
  const first = sel[0]
  let value = "#ffffff"
  if (target === "background") value = bg?.color ?? "#000000"
  else if (target === "text" && first?.type === "text") value = typed || first.color
  else if (target === "fill" && first?.type === "shape") value = first.fill
  else if (target === "stroke" && first?.type === "shape") value = first.stroke
  else return <Helper>Pick an item that has this colour first.</Helper>

  const saved: SlideGradient | null =
    target === "background"
      ? bg?.type === "gradient" && bg.gradient
        ? bg.gradient
        : null
      : target === "fill" && first?.type === "shape" && first.fillType === "gradient"
        ? (first.fillGradient ?? null)
        : null
  const gradient = saved && withStops(saved, value)
  const canGradient = target === "background" || target === "fill"

  const setGradient = (g: SlideGradient, final: ColourStep) => {
    const history = step(final)
    if (history === null) return
    if (target === "background") {
      if (bg)
        ps().setSlideBackground(
          { ...bg, type: "gradient", gradient: g, color: g.stops[0]!.color },
          history,
        )
      return
    }
    patchSelected(
      (e) =>
        e.type === "shape"
          ? { fillType: "gradient", fillGradient: g, fill: g.stops[0]!.color }
          : null,
      history,
    )
  }

  const onChange = (hex: string, final: ColourStep) => {
    if (target === "background") {
      if (!bg) return
      const history = step(final)
      if (history !== null) ps().setSlideBackground({ ...bg, type: "solid", color: hex }, history)
      return
    }
    if (target === "text" && liveText.current) {
      // Typed selections change on release, so a drag doesn't nest spans.
      if (final === "start" || final === "move") return
      if (liveText.current.style("color", hex)) return
      // The drag wrote nothing live, so its end is a change on its own.
      final = "once"
    }
    const history = step(final)
    if (history === null) return
    patchSelected((e) => {
      if (target === "text") return e.type === "text" ? { color: hex } : null
      if (e.type !== "shape") return null
      return target === "fill" ? { fill: hex, fillType: "solid" } : { stroke: hex }
    }, history)
  }

  return (
    <>
      {canGradient && (
        <div className="mb-2 flex gap-2">
          <Chip
            on={!gradient}
            onClick={() => {
              if (gradient) onChange(gradient.stops[0]!.color, "once")
            }}
          >
            Solid
          </Chip>
          <Chip
            on={!!gradient}
            onClick={() => {
              if (!gradient) setGradient(gradientFrom(value), "once")
            }}
          >
            Gradient
          </Chip>
        </div>
      )}
      {/* A new scope gets new editors, so a drag held on the last one stops there. */}
      {gradient ? (
        <GradientEditor
          key={scope}
          value={gradient}
          onChange={setGradient}
          documentColours={docColours}
        />
      ) : (
        <ColourPicker key={scope} value={value} onChange={onChange} documentColours={docColours} />
      )}
    </>
  )
}

// Animate

interface AnimPreset {
  id: string
  label: string
  type: ElementAnimation["type"]
  direction?: ElementAnimation["direction"]
  icon: LucideIcon
}

/** Only entrances the live output can play. */
const ANIM_PRESETS: AnimPreset[] = [
  { id: "none", label: "None", type: "none", icon: BanIcon },
  { id: "fade", label: "Fade", type: "fade", icon: BlendIcon },
  { id: "pop", label: "Pop", type: "pop", icon: SparkleIcon },
  { id: "zoom", label: "Zoom", type: "zoom", icon: ZoomInIcon },
  { id: "wipe", label: "Wipe", type: "wipe", direction: "right", icon: ChevronsRightIcon },
  { id: "rise", label: "Rise", type: "fly", direction: "up", icon: ArrowUpIcon },
  { id: "slide", label: "Slide in", type: "fly", direction: "left", icon: ArrowLeftIcon },
]

function presetOf(a: ElementAnimation | undefined): string {
  if (!a || a.type === "none") return "none"
  if (a.type === "fly") return a.direction === "up" || !a.direction ? "rise" : "slide"
  return a.type
}

function AnimatePanel({ sel }: { sel: SlideElement[] }) {
  const all = useCurrentElements()
  const a = sel[0]!.animation
  const cur = presetOf(a)
  const animated = all.filter((e) => e.animation && e.animation.type !== "none").length

  const patchAnim = (fn: (a: ElementAnimation) => Partial<ElementAnimation>, history = true) =>
    patchSelected(
      (e) =>
        e.animation && e.animation.type !== "none"
          ? { animation: { ...e.animation, ...fn(e.animation) } }
          : null,
      history,
    )

  const pick = (p: AnimPreset) => {
    patchSelected((e) =>
      p.type === "none"
        ? { animation: undefined }
        : {
            animation: {
              durationMs: 500,
              delayMs: 0,
              trigger: "auto",
              ...e.animation,
              type: p.type,
              direction: p.direction,
            },
          },
    )
    if (p.type !== "none") ps().previewBuilds()
  }

  return (
    <>
      <Section
        title="Entrance"
        action={
          <Button
            variant="ghost"
            size="xs"
            disabled={animated === 0}
            onClick={() => ps().previewBuilds()}
          >
            <PlayIcon /> Play
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-3">
          {ANIM_PRESETS.map((p) => (
            <Tile key={p.id} label={p.label} on={cur === p.id} onClick={() => pick(p)}>
              <p.icon className="size-6 text-text-2" aria-hidden />
            </Tile>
          ))}
        </div>
      </Section>
      {a && a.type !== "none" && (
        <>
          <Section title="Start">
            <div className="flex gap-2">
              <Chip
                on={(a.trigger ?? "auto") === "auto"}
                onClick={() => patchAnim(() => ({ trigger: "auto" }))}
              >
                With the slide
              </Chip>
              <Chip
                on={a.trigger === "click"}
                onClick={() => patchAnim(() => ({ trigger: "click" }))}
              >
                On click
              </Chip>
            </div>
            <Helper>On click waits for Next before it plays.</Helper>
          </Section>
          <SliderRow
            label="Speed"
            unit=" s"
            value={a.durationMs / 1000}
            min={0.2}
            max={3}
            step={0.1}
            onStart={sliderStart}
            onChange={(v) => patchAnim(() => ({ durationMs: Math.round(v * 1000) }), false)}
          />
          <SliderRow
            label="Delay"
            unit=" s"
            value={a.delayMs / 1000}
            min={0}
            max={5}
            step={0.1}
            onStart={sliderStart}
            onChange={(v) => patchAnim(() => ({ delayMs: Math.round(v * 1000) }), false)}
          />
          {sel.length === 1 && (
            <div className="mt-4 flex items-center justify-between">
              <span className="text-[14px] text-text-2">Order</span>
              <Stepper
                label="Animation order"
                value={(a.order ?? 0) + 1}
                min={1}
                max={Math.max(1, animated)}
                onChange={(v) => patchAnim(() => ({ order: v - 1 }))}
              />
            </div>
          )}
          {sel.every((e) => e.type === "text") && (
            <SwitchRow
              label="One line at a time"
              checked={!!a.byParagraph}
              onChange={(byParagraph) => patchAnim(() => ({ byParagraph }))}
            />
          )}
        </>
      )}
    </>
  )
}

// Transition

const DIRECTIONS = [
  { id: "left", label: "Left", icon: ArrowLeftIcon },
  { id: "right", label: "Right", icon: ArrowRightIcon },
  { id: "up", label: "Up", icon: ArrowUpIcon },
  { id: "down", label: "Down", icon: ArrowDownIcon },
] as const

function TransitionPanel() {
  // The master, the slide shown and the one before it. A change to any other
  // slide or to the title does not render the panel.
  const master = usePresentationStore((s) => s.draft?.master ?? null)
  const slide = useActiveSlide()
  const themeMode = useThemeMode()
  const [token, setToken] = useState(0)
  // The theme Studio has no slide to pick. Its sample slide stands in for the preview.
  const sample = usePresentationStore((s) => (themeMode ? (s.draft?.slides[0] ?? null) : null))
  const shown = themeMode ? sample : slide
  const globalTransition = useSettingsStore((s) => s.defaultTransition)
  const before = usePresentationStore((s) => {
    if (themeMode || !shown || !s.draft) return null
    const at = s.draft.slides.findIndex((x) => x.id === shown.id)
    return s.draft.slides[at - 1] ?? null
  })
  if (!master || !shown)
    return <Helper>Transitions belong to slides. Leave the master to set one.</Helper>
  // A slide with no transition of its own airs with the master's, then the
  // default set in Screens, so show the one the room will see.
  const own = themeMode ? master.transition : (shown.transition ?? master.transition)
  const spec: TransitionSpec = own ?? globalTransition
  const set = (patch: Partial<TransitionSpec>, history = true) => {
    if (themeMode) ps().updateTransition(patch, history)
    else ps().setSlidesTransition([shown.id], { ...spec, ...patch }, history)
    if (history) setToken((t) => t + 1)
  }

  return (
    <>
      <TransitionPreview
        spec={spec}
        token={token}
        from={before ? flattenForDisplay(before, master) : null}
        to={flattenForDisplay(shown, master)}
      />
      <Section
        title={themeMode ? "Into every slide" : "Into this slide"}
        action={
          <Button
            variant="ghost"
            size="xs"
            disabled={spec.type === "none"}
            onClick={() => setToken((t) => t + 1)}
          >
            <PlayIcon /> Play
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-2">
          {TRANSITION_PRESETS.map((t) => (
            <Chip
              key={t.type}
              on={spec.type === t.type}
              onClick={() => set({ type: t.type })}
              className="w-full"
            >
              {t.label}
            </Chip>
          ))}
        </div>
        {!own && (
          <Helper>
            {transitionName(spec.type)}, the default in Screens. Pick one to give{" "}
            {themeMode ? "this theme" : "this slide"} its own.
          </Helper>
        )}
      </Section>
      {(spec.type === "cover" || spec.type === "slide") && (
        <Section title="Moves">
          <div className="grid grid-cols-4 gap-2">
            {DIRECTIONS.map((d) => (
              <Chip
                key={d.id}
                on={spec.direction === d.id}
                onClick={() => set({ direction: d.id })}
                aria-label={`Moves ${d.label.toLowerCase()}`}
                className="flex w-full items-center justify-center"
              >
                <d.icon className="size-4" aria-hidden />
              </Chip>
            ))}
          </div>
        </Section>
      )}
      {spec.type !== "none" && (
        <SliderRow
          label="Speed"
          unit=" s"
          value={spec.durationMs / 1000}
          min={0.1}
          max={2}
          step={0.05}
          onStart={sliderStart}
          onChange={(v) => set({ durationMs: Math.round(v * 1000) }, false)}
        />
      )}
      {themeMode ? (
        <Helper>
          Slides in a deck that uses this theme start with this transition. A slide can set its own.
        </Helper>
      ) : (
        <Button
          variant="secondary"
          className="mt-5 w-full"
          onClick={() => ps().setSlidesTransition(null, spec)}
        >
          Use on all slides
        </Button>
      )}
    </>
  )
}

/** A small replay of the move from the slide before into this one. */
function TransitionPreview({
  spec,
  token,
  from,
  to,
}: {
  spec: TransitionSpec
  token: number
  from: Slide | null
  to: Slide
}) {
  const transition = {
    duration: spec.type === "none" ? 0 : spec.durationMs / 1000,
    ease: "easeInOut" as const,
  }
  return (
    <div
      className="relative mt-1 aspect-video overflow-hidden rounded-md bg-ink"
      aria-label="Transition preview"
      role="img"
    >
      {from && <ScaledSlideView slide={from} videos="still" className="absolute inset-0" />}
      {/* A new key on each Play mounts the slide again and runs its entrance. */}
      <motion.div
        key={token}
        className="absolute inset-0"
        variants={buildVariants(spec)}
        initial={token === 0 ? false : "enter"}
        animate="center"
        transition={transition}
      >
        <ScaledSlideView slide={to} videos="still" className="size-full" />
      </motion.div>
    </div>
  )
}
