import { useMemo, useSyncExternalStore } from "react"
import type { SlideFit } from "@/lib/schedule-slides"
import { fontGeneration, onFontsLoaded } from "@/lib/measure-canvas"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * What the main screen splits passages and hymns for, as React state, so a
 * list of slides rebuilds when the screen's shape, Keep words large or Word
 * size changes, or when a font finishes loading and words measure anew.
 */
export function useSlideFit(): SlideFit {
  const screen = useOutputStore((s) => s.monitor?.size)
  const large = useSettingsStore((s) => s.keepWordsLarge)
  const wordSize = useSettingsStore((s) => s.wordSize)
  const fonts = useSyncExternalStore(onFontsLoaded, fontGeneration)
  return useMemo(
    () => ({ screen, large, size: wordSize / 100 }),
    // A new font gives a new fit, so lists built from it split again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [screen, large, wordSize, fonts],
  )
}
