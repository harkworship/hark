/**
 * A slide split into the two layers the output animates: the background
 * first, then the elements with their builds. The live output and the Studio
 * preview both draw slides with this.
 */
import type { ReactNode } from "react"
import type { Slide } from "@/types/presentation"
import type { TransitionSpec } from "@/types/transition"
import { buildStartDelaySeconds } from "@/lib/transition"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { BackgroundMotionLayer } from "@/components/broadcast/transition-compositor"

export function slideLayers(
  slide: Slide,
  transition: TransitionSpec,
  buildStep: number,
  /** `playAudio` plays the slide's sound. Only the main screen asks for it. */
  opts: { playAudio?: boolean } = {},
): { background: ReactNode; foreground: ReactNode } {
  return {
    background: (
      <BackgroundMotionLayer motion={slide.background.motion}>
        <ScaledSlideView slide={slide} videos="play" layer="background" />
      </BackgroundMotionLayer>
    ),
    foreground: (
      <ScaledSlideView
        slide={slide}
        videos="play"
        layer="foreground"
        animateBuilds
        buildDelaySeconds={buildStartDelaySeconds(transition)}
        buildStep={buildStep}
        playAudio={opts.playAudio}
      />
    ),
  }
}
