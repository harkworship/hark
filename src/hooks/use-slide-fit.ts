import { useMemo } from "react"
import type { SlideFit } from "@/lib/schedule-slides"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * What the main screen splits passages and hymns for, as React state, so a
 * list of slides rebuilds when the screen's shape, Keep words large or Word
 * size changes.
 */
export function useSlideFit(): SlideFit {
  const screen = useOutputStore((s) => s.monitor?.size)
  const large = useSettingsStore((s) => s.keepWordsLarge)
  const wordSize = useSettingsStore((s) => s.wordSize)
  return useMemo(() => ({ screen, large, size: wordSize / 100 }), [screen, large, wordSize])
}
