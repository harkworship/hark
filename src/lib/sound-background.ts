/** The sound background's names, its schedule item, and what the windows say to each other. */
import type { MediaItem } from "@/types"
import type { SoundColours, SoundLook } from "@/types/sound-background"

export const LOOK_NAMES: Record<SoundLook, string> = { glow: "Glow", waves: "Waves", rays: "Rays" }

export const COLOUR_NAMES: Record<SoundColours, string> = {
  match: "Match background",
  church: "Church",
  own: "My own",
}

/** A new sound background for the schedule. A service can hold more than one. */
export const soundMedia = (): MediaItem => ({
  id: `sound-${crypto.randomUUID()}`,
  kind: "sound",
  src: "",
  path: "",
  name: "Sound background",
  fit: "cover",
  loop: false,
  mute: true,
})

/** How loud the music is, about 25 times a second. The backend sends it to every window. */
export const SOUND_LEVEL = "sound_level"

/** The input stopped sending sound, or sends it again. Both carry the run's number. */
export const SOUND_LOST = "sound_input_lost"
export const SOUND_BACK = "sound_input_back"

/** The room screen can't move the light, so it stays still. Carries a {@link SoundStuck}. */
export const SOUND_STUCK = "sound_background_stuck"

/** `busy`: the computer can't keep up. `graphics`: its graphics can't draw it. */
export type SoundStuck = "busy" | "graphics"
