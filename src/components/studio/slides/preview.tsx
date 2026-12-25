/**
 * Preview plays the deck the way the output will. It takes the same slides
 * (hidden ones left out), the same transitions, the same layered renderer and
 * the same build steps as the live output, so a press here does what Next
 * does on air.
 */
import { useCallback, useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react"
import { FocusScope } from "radix-ui/internal"
import { Button } from "@/components/ui/button"
import { outputSlides } from "@/lib/flatten-slide"
import { nextBuildStep, totalClickSteps } from "@/lib/element-builds"
import { slideFrameKeys } from "@/lib/slide-frame"
import { resolveTransition } from "@/lib/transition"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import { LayeredTransition } from "@/components/broadcast/transition-compositor"
import { slideLayers } from "@/components/broadcast/slide-layers"
import { fitScreen } from "@/lib/screen-geometry"
import { HintRow } from "../shell"

interface Place {
  /** The slide, among the slides that air. */
  at: number
  /** How many click builds are showing. */
  build: number
}

export function DeckPreview({ onClose }: { onClose: () => void }) {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const globalTransition = useSettingsStore((s) => s.defaultTransition)
  const slides = useMemo(
    () => (draft ? outputSlides(draft.slides, draft.master, draft.size) : []),
    [draft],
  )
  const [place, setPlace] = useState<Place>(() => ({
    at: Math.max(
      0,
      slides.findIndex((s) => s.id === activeSlideId),
    ),
    build: 0,
  }))
  const i = Math.min(place.at, slides.length - 1)
  const slide = slides[i]
  const build = slide ? place.build : 0

  // Builds first, then slides, as Next and Back do on air.
  const step = useCallback(
    (d: 1 | -1) =>
      setPlace((p) => {
        const at = Math.min(p.at, slides.length - 1)
        const next = nextBuildStep(slides[at], p.build, d)
        if (next !== null) return { at, build: next }
        const to = at + d
        if (to < 0 || to >= slides.length) return p
        return { at: to, build: d < 0 ? totalClickSteps(slides[to]) : 0 }
      }),
    [slides],
  )

  // Keys go to the preview while it is up, so the canvas behind never sees them.
  // A focused button keeps Space for itself.
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const onKey = (e: KeyboardEvent) => {
        if (e.key === " " && e.target !== node) return
        if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") step(1)
        else if (e.key === "ArrowLeft" || e.key === "PageUp") step(-1)
        else if (e.key === "Home") setPlace({ at: 0, build: 0 })
        else if (e.key === "End") setPlace({ at: Math.max(0, slides.length - 1), build: 0 })
        else if (e.key === "Escape") onClose()
        else return
        e.preventDefault()
        e.stopPropagation()
      }
      node.addEventListener("keydown", onKey)
      return () => node.removeEventListener("keydown", onKey)
    },
    [step, onClose, slides.length],
  )

  if (!draft) return null
  const transition = slide
    ? resolveTransition({ slide: slide.transition, global: globalTransition })
    : null
  const builds = totalClickSteps(slide)
  const canBack = i > 0 || build > 0
  const canNext = i < slides.length - 1 || build < builds

  // Tab stays inside the preview, and focus goes back to where it was on close.
  return (
    <FocusScope.Root
      asChild
      trapped
      loop
      onMountAutoFocus={(e) => {
        e.preventDefault()
        ;(e.currentTarget as HTMLElement).focus()
      }}
    >
      <div
        ref={ref}
        // Every key stays here, so undo, redo and zoom can't change the deck behind.
        onKeyDown={(e) => e.stopPropagation()}
        tabIndex={-1}
        role="dialog"
        aria-modal
        aria-label={
          slide ? `Preview, slide ${i + 1} of ${slides.length}` : "Preview, nothing to show"
        }
        className="fixed inset-0 z-[80] flex flex-col bg-black outline-none"
      >
        <div
          className="[container-type:size] relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
          onClick={() => step(1)}
        >
          {slide && transition ? (
            <div
              className="relative shrink-0 overflow-hidden"
              style={fitScreen({ width: draft.size.w, height: draft.size.h })}
            >
              <LayeredTransition
                transition={transition}
                {...slideFrameKeys(slide)}
                {...slideLayers(slide, transition, build)}
              />
            </div>
          ) : (
            <p className="text-center text-[15px] text-text-2">
              Every slide is hidden, so nothing shows on screen.
            </p>
          )}
        </div>
        <div className="flex h-16 shrink-0 items-center gap-4 px-6 text-text">
          <Button
            variant="secondary"
            size="icon-sm"
            aria-label="Previous slide"
            onClick={() => step(-1)}
            disabled={!canBack}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="min-w-24 text-center text-[14px]" aria-live="polite">
            {slide ? `${i + 1} of ${slides.length}` : "No slides"}
            {builds > 0 && ` · Build ${build} of ${builds}`}
          </span>
          <Button
            variant="secondary"
            size="icon-sm"
            aria-label="Next slide"
            onClick={() => step(1)}
            disabled={!canNext}
          >
            <ChevronRightIcon />
          </Button>
          <div className="flex-1">
            <HintRow
              hints={[
                ["←→", "Step"],
                ["Esc", "Close preview"],
              ]}
            />
          </div>
          <Button variant="secondary" onClick={onClose}>
            <XIcon /> Close preview
          </Button>
        </div>
      </div>
    </FocusScope.Root>
  )
}
