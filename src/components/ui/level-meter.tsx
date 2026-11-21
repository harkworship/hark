import type { ComponentProps } from "react"
import { useAudioStore } from "@/stores/audio-store"
import { cn } from "@/lib/utils"

const LIT = [
  "data-lit:bg-confidence-high",
  "data-lit:bg-confidence-high",
  "data-lit:bg-confidence-high",
  "data-lit:bg-confidence-high",
  "data-lit:bg-confidence-mid",
  "data-lit:bg-confidence-low",
] as const

/** RMS of 0.25 fills the meter. The curve lifts quiet speech. */
function litBars(rms: number, bars: number): number {
  return Math.round(Math.pow(Math.min(rms / 0.25, 1), 0.4) * bars)
}

/** Bar heights in px for the island's meter, drawn as a short waveform. */
const WAVE = [5, 8, 6, 11, 9, 13, 8, 10, 6, 4]

/**
 * Microphone level. Audio levels arrive many times a second, so the meter
 * subscribes to the store itself and flips attributes on its bars instead of
 * re-rendering. The "hear" tone is the island's Glacier waveform.
 */
function LevelMeter({
  className,
  bars = 4,
  tone = "level",
  ...props
}: ComponentProps<"div"> & { bars?: number; tone?: "level" | "hear" }) {
  const bind = (el: HTMLDivElement | null) => {
    if (!el) return
    const spans = Array.from(el.children) as HTMLElement[]
    let shown = -1
    const paint = (rms: number) => {
      const lit = litBars(rms, bars)
      if (lit === shown) return
      shown = lit
      el.setAttribute("aria-valuenow", String(Math.round((lit / bars) * 100)))
      spans.forEach((s, i) => s.toggleAttribute("data-lit", i < lit))
    }
    paint(useAudioStore.getState().level.rms)
    return useAudioStore.subscribe((s) => paint(s.level.rms))
  }

  return (
    <div
      ref={bind}
      data-slot="level-meter"
      className={cn("flex items-end gap-px", className)}
      role="meter"
      aria-valuenow={0}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Microphone level"
      {...props}
    >
      {Array.from({ length: bars }, (_, i) => (
        <span
          key={i}
          className={cn(
            "w-0.75 rounded-sm transition-[background-color] duration-(--duration-instant)",
            tone === "hear"
              ? "bg-white/20 data-lit:bg-hear"
              : ["bg-muted-foreground/15", LIT[Math.min(i, LIT.length - 1)]],
          )}
          style={{ height: `${tone === "hear" ? WAVE[i % WAVE.length] : 6 + i * 2.5}px` }}
        />
      ))}
    </div>
  )
}

export { LevelMeter }
