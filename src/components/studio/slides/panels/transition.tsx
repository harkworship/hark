import { useState } from "react"
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, PlayIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MotionDiv } from "@/components/ui/motion-div"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { Slide } from "@/types/presentation"
import type { TransitionSpec } from "@/types/transition"
import { buildVariants } from "@/lib/transition"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Chip, Helper, Section } from "../../shell"
import { SliderRow } from "../../fields"
import { TRANSITION_PRESETS, transitionName } from "../menus"
import { useActiveSlide, useThemeMode } from "../hooks"
import { ps, sliderStart } from "../toolbars/panels-behind"

const DIRECTIONS = [
  { id: "left", label: "Left", icon: ArrowLeftIcon },
  { id: "right", label: "Right", icon: ArrowRightIcon },
  { id: "up", label: "Up", icon: ArrowUpIcon },
  { id: "down", label: "Down", icon: ArrowDownIcon },
] as const

export function TransitionPanel() {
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
    if (themeMode) ps().updateMasterTransition(patch, history)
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
      <MotionDiv
        key={token}
        className="absolute inset-0"
        variants={buildVariants(spec)}
        initial={token === 0 ? false : "enter"}
        animate="center"
        transition={transition}
      >
        <ScaledSlideView slide={to} videos="still" className="size-full" />
      </MotionDiv>
    </div>
  )
}
