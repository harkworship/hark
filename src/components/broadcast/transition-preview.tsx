import { useEffect, useState } from "react"
import { TransitionCompositor } from "@/components/broadcast/transition-compositor"
import { transitionDurationSeconds } from "@/lib/transition"
import type { TransitionSpec } from "@/types/transition"

/**
 * A small looping preview that plays the transition between two sample frames
 * while you pick or adjust it. Each cycle lasts the duration plus a short hold
 * and always uses the current spec.
 */
export function TransitionPreview({ transition }: { transition: TransitionSpec }) {
  const [n, setN] = useState(0)
  const cycleMs = Math.max(1400, Math.round(transitionDurationSeconds(transition) * 1000) + 1100)

  useEffect(() => {
    // Call setState from the timer callback rather than the effect body, which
    // keeps the lint rule happy. The countdown ticker does the same.
    const id = setInterval(() => setN((v) => v + 1), cycleMs)
    return () => clearInterval(id)
  }, [cycleMs])

  const which = n % 2

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-md border border-hairline bg-black">
      <TransitionCompositor contentKey={`preview-${which}`} transition={transition}>
        <PreviewCard variant={which} />
      </TransitionCompositor>
      <span className="pointer-events-none absolute right-1.5 bottom-1 text-[0.625rem] font-medium text-white/60">
        Preview
      </span>
    </div>
  )
}

function PreviewCard({ variant }: { variant: number }) {
  const a = variant === 0
  return (
    <div
      className="absolute inset-0 flex items-center justify-center"
      style={{
        background: a
          ? "linear-gradient(135deg,#1e3a8a,#0f172a)"
          : "linear-gradient(135deg,#6d28d9,#0f172a)",
      }}
    >
      <span className="text-2xl font-semibold tracking-tight text-white/90">
        {a ? "Slide A" : "Slide B"}
      </span>
    </div>
  )
}
