/**
 * Hooks for the words the text tools work on. In the Song designer a chorus
 * styled apart has its own text and effect, so the toolbar, the Fonts panel
 * and the Effects panel read through these instead of the verse fields.
 */
import type { BroadcastTheme, ThemeSongDesign } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { songBoxesFor, songDesignOf } from "@/lib/song-style"
import { chorusOnShow, sampleOf, useThemeUi } from "./studio-ui"

/** True when the text tools edit the chorus style. */
export function useEditsChorus(): boolean {
  const onChorus = useThemeUi(chorusOnShow)
  return useBroadcastStore((s) => onChorus && !!s.draftTheme?.song?.chorus)
}

/** The verse text style the tools show: the chorus style on a chorus styled apart. */
export function useVerseText(): BroadcastTheme["verseText"] | null {
  const chorus = useEditsChorus()
  return useBroadcastStore(
    (s) => (chorus ? s.draftTheme?.song?.chorus?.text : s.draftTheme?.verseText) ?? null,
  )
}

/** The text effect the tools show. */
export function useTextEffect(): BroadcastTheme["textEffect"] {
  const chorus = useEditsChorus()
  return useBroadcastStore(
    (s) => (chorus ? s.draftTheme?.song?.chorus?.effect : s.draftTheme?.textEffect) ?? null,
  )
}

/** True in the Song designer. */
export function useSongMode(): boolean {
  return useThemeUi((s) => s.mode === "song")
}

/** One field of the song look. Each value is a primitive or a stored object, so it is stable. */
export function useSong<K extends keyof ThemeSongDesign>(key: K): ThemeSongDesign[K] | null {
  return useBroadcastStore((s) => (s.draftTheme ? songDesignOf(s.draftTheme)[key] : null))
}

/** The name of the verse role: "Verse text", or "Chorus text" on a chorus slide. */
export function useVerseName(): string {
  return useThemeUi((s) => (chorusOnShow(s) ? "Chorus text" : "Verse text"))
}

/** The alignment a hymn slide's layout gives the words, or null outside the Song designer. */
export function useLayoutAlign(): "left" | "center" | "right" | null {
  const verse = useThemeUi((s) => (s.mode === "song" ? sampleOf(s) : null))
  return useBroadcastStore((s) => {
    const t = s.draftTheme
    if (!t || !verse) return null
    return songBoxesFor(t, verse).align
  })
}
