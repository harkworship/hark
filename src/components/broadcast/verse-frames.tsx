import type { ReactNode } from "react"
import { buildStartDelaySeconds } from "@/lib/transition"
import type { TransitionSpec } from "@/types/transition"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import { BackgroundMotionLayer, CanvasFrame } from "./transition-compositor"

/**
 * The two layers a verse airs as: the background with its slow motion, and
 * the words, which build in after the transition. The output and the Theme
 * Studio's Play transition both use this, so the preview is the real thing.
 */
export function verseFrames(
  theme: BroadcastTheme,
  verse: VerseRenderData,
  transition: TransitionSpec,
): { background: ReactNode; foreground: ReactNode } {
  return {
    background: (
      <BackgroundMotionLayer motion={theme.background.motion}>
        <CanvasFrame theme={theme} verse={verse} layer="background" />
      </BackgroundMotionLayer>
    ),
    foreground: (
      <CanvasFrame
        theme={theme}
        verse={verse}
        layer="foreground"
        revealDelaySeconds={buildStartDelaySeconds(transition)}
      />
    ),
  }
}
