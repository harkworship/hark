import { useCallback } from "react"
import { adaptThemeToScreen } from "@/lib/screen-geometry"
import { BlackFrame, LayeredTransition } from "@/components/broadcast/transition-compositor"
import { verseFrames } from "@/components/broadcast/verse-frames"
import { previewSize, useThemeUi } from "../studio-ui"
import { playSpec, startPlay } from "../actions"

/**
 * The Play transition run: black, then the theme coming in with the output's
 * own layers and transition. The words layer starts out empty rather than
 * absent, so it animates in after the background the way a verse does on
 * air. It sits over the slide and takes no pointer.
 */
export function PlayLayer() {
  const run = useThemeUi((s) => s.play)
  // Mounted on black; the next frame brings the theme in, so the change animates.
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const id = requestAnimationFrame(startPlay)
    return () => cancelAnimationFrame(id)
  }, [])
  if (!run) return null
  const spec = playSpec(run.theme)
  const playTheme = adaptThemeToScreen(run.theme, previewSize())
  const frames = run.on ? verseFrames(playTheme, run.verse, spec) : null
  return (
    <div
      key={run.id}
      ref={ref}
      aria-hidden
      data-testid="play-layer"
      data-on={run.on ? "" : undefined}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden bg-black"
    >
      <LayeredTransition
        transition={spec}
        backgroundKey={run.on ? "play:bg" : "play:black"}
        background={frames?.background ?? <BlackFrame />}
        foregroundKey={run.on ? "play:fg" : "play:empty"}
        foreground={frames?.foreground ?? <span />}
      />
    </div>
  )
}
