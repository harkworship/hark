export type SoundLook = "glow" | "waves" | "rays"

/** Where the light's colours come from. */
export type SoundColours = "match" | "church" | "own"

/** The light that moves with the music, between the background and the words. */
export interface SoundLight {
  look: SoundLook
  /** Four `#rrggbb` colours. */
  colours: string[]
  /** How strongly it follows the music, 0 to 1. */
  strength: number
  /** The words are dark, so the light stays a gentle tint. */
  light: boolean
}

/** How loud each part of the music is, 0 to 1. */
export interface SoundLevel {
  low: number
  mid: number
  high: number
}
