/** The light behind the words that moves with the music: when it shows, and in which colours. */
import { colourLuminance } from "@/lib/readability"
import { songSlideTheme } from "@/lib/song-style"
import { backgroundColours, chosenColours, matchColours } from "@/lib/sound-colours"
import { useBrandStore } from "@/stores/brand-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSoundBackground } from "@/stores/sound-background-store"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import type { SoundLight } from "@/types/sound-background"
import type { BroadcastState } from "./state"

/** Words darker than this sit on a light background, so the light stays gentle. */
const DARK_WORDS = 0.18

/** What the light sits on: its colours, or the picture to take them from, and whether the words are dark. */
export interface Behind {
  colours: string[]
  picture: string | null
  darkWords: boolean
}

type OnScreen = Pick<
  BroadcastState,
  | "program"
  | "programKind"
  | "programMedia"
  | "programSlide"
  | "programCountdown"
  | "themes"
  | "songThemeId"
>

/** What the light sits on behind words drawn in `theme`. */
export function behindTheme(theme: BroadcastTheme, verse: VerseRenderData | null): Behind {
  const { background, verseText } = songSlideTheme(theme, verse)
  return {
    ...backgroundColours(background, background.image?.url),
    darkWords: colourLuminance(verseText.color) < DARK_WORDS,
  }
}

/** The light on its own, from the schedule. It is on black, in the colours of the song theme. */
export function behindItem(s: Pick<BroadcastState, "themes" | "songThemeId">): Behind {
  const song = s.themes.find((t) => t.id === s.songThemeId) ?? s.themes[0]!
  return { ...behindTheme(song, null), darkWords: false }
}

/** A hymn's title slide has no lines, but its number and title are words. */
const hasWords = (verse: VerseRenderData | null) =>
  !!verse && (verse.segments.length > 0 || verse.song?.kind === "title")

const showsItem = (s: OnScreen) =>
  s.programMedia?.kind === "sound" && !s.programCountdown && !s.programSlide && !hasWords(s.program)

/** What is on screen that the light may move behind, or null when it stays away. */
export function behindWords(s: OnScreen, theme: BroadcastTheme): Behind | null {
  const { soundOnReadings } = useSettingsStore.getState()
  if (showsItem(s)) return behindItem(s)
  if (s.programCountdown) return null
  if (s.programSlide) {
    if (!soundOnReadings) return null
    const { background, elements } = s.programSlide
    const words = elements.find((el) => el.type === "text")
    return {
      ...backgroundColours(background, background.image?.src),
      darkWords: !!words && colourLuminance(words.color) < DARK_WORDS,
    }
  }
  const verse = s.program
  if (!verse || !hasWords(verse)) return null
  if (s.programKind !== "song" && !soundOnReadings) return null
  return behindTheme(theme, verse)
}

/** The four colours of the light over `behind`. */
function soundColoursFor(behind: Behind): string[] {
  const { soundColours, soundOwnColours } = useSettingsStore.getState()
  const church = useBrandStore.getState().colours
  if (soundColours === "own") return chosenColours(soundOwnColours)
  if (soundColours === "church" && church.length > 0) return chosenColours(church)
  const picture = behind.picture && useSoundBackground.getState().pictures[behind.picture]
  return matchColours(picture || behind.colours, behind.darkWords)
}

/** The light as the church set it up, over `behind`. */
export function lightOver(behind: Behind): SoundLight {
  const { soundLook, soundStrength } = useSettingsStore.getState()
  return {
    look: soundLook,
    colours: soundColoursFor(behind),
    strength: soundStrength / 100,
    light: behind.darkWords,
  }
}

/**
 * The light for what is on screen, or null when there is none. On its own it
 * stays up when it is paused, stuck or turned off, since the room would have
 * only black without it. No music is followed then, so it settles.
 */
export function soundFor(s: OnScreen, theme: BroadcastTheme): SoundLight | null {
  const { soundBackground } = useSettingsStore.getState()
  const { paused, stuck } = useSoundBackground.getState()
  if ((!soundBackground || paused || stuck) && !showsItem(s)) return null
  const behind = behindWords(s, theme)
  return behind && lightOver(behind)
}
