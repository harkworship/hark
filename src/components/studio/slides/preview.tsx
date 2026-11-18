/**
 * Preview plays the deck the way the output will: hidden slides skipped,
 * each slide's transition through the same compositor, builds included.
 */
import { useCallback, useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { visibleSlides } from "@/lib/presentation-migrate"
import { usePresentationStore } from "@/stores/presentation-store"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { TransitionCompositor } from "@/components/broadcast/transition-compositor"
import { HintRow } from "../shell"

export function DeckPreview({ onClose }: { onClose: () => void }) {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const slides = useMemo(() => (draft ? visibleSlides(draft.slides) : []), [draft])
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      slides.findIndex((s) => s.id === activeSlideId),
    ),
  )
  const i = Math.min(at, slides.length - 1)
  const slide = slides[i]
  const flat = useMemo(
    () => (slide && draft ? flattenForDisplay(slide, draft.master) : null),
    [slide, draft],
  )

  const step = useCallback(
    (d: number) => setAt((n) => Math.max(0, Math.min(slides.length - 1, n + d))),
    [slides.length],
  )

  // Keys go to the preview while it is up, so the canvas behind never sees them.
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      node.focus()
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") step(1)
        else if (e.key === "ArrowLeft" || e.key === "PageUp") step(-1)
        else if (e.key === "Home") setAt(0)
        else if (e.key === "End") setAt(slides.length - 1)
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

  if (!draft || !slide || !flat) return null
  const transition = slide.transition ?? draft.master.transition ?? DEFAULT_TRANSITION

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal
      aria-label={`Preview, slide ${i + 1} of ${slides.length}`}
      className="fixed inset-0 z-[80] flex flex-col bg-black outline-none"
    >
      <div className="relative min-h-0 flex-1" onClick={() => step(1)}>
        <div className="absolute inset-0 m-auto aspect-video max-h-full max-w-full">
          <TransitionCompositor contentKey={slide.id} transition={transition}>
            <ScaledSlideView slide={flat} className="absolute inset-0" animateBuilds />
          </TransitionCompositor>
        </div>
      </div>
      <div className="flex h-16 shrink-0 items-center gap-4 px-6 text-text">
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Previous slide"
          onClick={() => step(-1)}
          disabled={i === 0}
        >
          <ChevronLeftIcon />
        </Button>
        <span className="min-w-24 text-center text-[14px]" aria-live="polite">
          {i + 1} of {slides.length}
        </span>
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Next slide"
          onClick={() => step(1)}
          disabled={i === slides.length - 1}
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
  )
}
