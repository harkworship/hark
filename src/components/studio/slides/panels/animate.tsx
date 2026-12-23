import {
  ArrowLeftIcon,
  ArrowUpIcon,
  BanIcon,
  BlendIcon,
  ChevronsRightIcon,
  PlayIcon,
  ZoomInIcon,
  SparkleIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import type { ElementAnimation, SlideElement } from "@/types/presentation"
import { Chip, Helper, Section } from "../../shell"
import { SliderRow, Stepper, SwitchRow, Tile } from "../../fields"
import { patchSelected } from "../actions"
import { useCurrentElements } from "../hooks"
import { ps, sliderStart } from "../toolbars/panels-behind"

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

export function AnimatePanel({ sel }: { sel: SlideElement[] }) {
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
