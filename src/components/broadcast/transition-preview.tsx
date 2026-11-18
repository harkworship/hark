import { useEffect, useState } from "react"
import { TransitionCompositor } from "@/components/broadcast/transition-compositor"
import { transitionDurationSeconds } from "@/lib/transition"
import type { TransitionSpec } from "@/types/transition"

/**
 * A small looping preview that plays the given transition between two sample
 * frames, so picking/adjusting a transition shows what it looks like. It cycles
 * on a timer (duration + a short hold) and always reflects the current spec.
 */
export function TransitionPreview({ transition }: { transition: TransitionSpec }) {
  const [n, setN] = useState(0)
  const cycleMs = Math.max(1400, Math.round(transitionDurationSeconds(transition) * 1000) + 1100)

  useEffect(() => {
    // setState in a timer callback (not synchronously in the effect body) — the
    // same pattern as the countdown ticker, and lint-safe.
    const id = setInterval(() => setN((v) => v + 1), cycleMs)
    return () => clearInterval(id)
  }, [cycleMs])

  const which = n % 2

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-black">
      <TransitionCompositor contentKey={`preview-${which}`} transition={transition}>
        <PreviewCard variant={which} />
      </TransitionCompositor>
      <span className="pointer-events-none absolute bottom-1 right-1.5 text-[0.625rem] font-medium text-white/60">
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
