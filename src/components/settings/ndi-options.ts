/** The choices for an NDI picture, the same in Settings and in Screens. */
import type { NdiAlphaMode, NdiFrameRate, NdiResolution } from "@/types/ndi"

export const NDI_SIZES: [NdiResolution, string][] = [
  ["r720p", "HD (720p)"],
  ["r1080p", "Full HD (1080p)"],
  ["r4k", "4K (2160p)"],
]

const RATES: [NdiFrameRate, string][] = [
  ["fps24", "24"],
  ["fps25", "25"],
  ["fps2997", "29.97"],
  ["fps30", "30"],
  ["fps50", "50"],
  ["fps5994", "59.94"],
  ["fps60", "60"],
]

/** The frame rates, in the unit each place writes: "fps" in Screens, the words in Settings. */
export const ndiRates = (unit: "fps" | "frames per second"): [NdiFrameRate, string][] =>
  RATES.map(([rate, number]) => [rate, `${number} ${unit}`])

export const NDI_BACKGROUNDS: [NdiAlphaMode, string][] = [
  ["noneOpaque", "Solid"],
  ["straightAlpha", "See-through"],
  ["premultipliedAlpha", "See-through (premultiplied)"],
]
