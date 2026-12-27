/** Which Library item is the logo, and how it plays. Saved in the settings. */
import type { MediaItem, Slide } from "@/types"

export interface Logo {
  kind: "presentation" | "media"
  /** The item's id in the Library. It can point at one that has since been removed. */
  id: string
  /** How long each slide of a presentation stays before the next, in seconds. */
  slideSeconds: number
  /** A video plays its sound. */
  sound: boolean
}

/**
 * The logo as the room has it: a copy, so choosing another one, or changing
 * how it plays, leaves the room alone.
 */
export interface LogoUp extends Pick<Logo, "id" | "slideSeconds" | "sound"> {
  name: string
  /** A deck's slides, ready to draw. Empty for a picture or video. */
  slides: Slide[]
  /** Which slide is up. */
  index: number
  media: MediaItem | null
}

/** The choices for how long a slide stays. */
export const LOGO_SECONDS = [5, 10, 15, 20, 30, 60]

const DEFAULTS = { slideSeconds: 10, sound: false }

export const newLogo = (kind: Logo["kind"], id: string): Logo => ({ kind, id, ...DEFAULTS })

/** The logo as it was saved. Undefined, so no logo, when it names no item. */
export function savedLogo(v: unknown): Logo | undefined {
  if (typeof v !== "object" || v === null) return undefined
  const { kind, id, slideSeconds, sound } = v as Partial<Record<keyof Logo, unknown>>
  if ((kind !== "presentation" && kind !== "media") || typeof id !== "string" || !id) {
    return undefined
  }
  return {
    kind,
    id,
    slideSeconds: LOGO_SECONDS.find((s) => s === slideSeconds) ?? DEFAULTS.slideSeconds,
    sound: sound === true,
  }
}
