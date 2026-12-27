import type { AlertLook } from "@/lib/alert"
import { contrastRatio, luminance, parseColour, READABLE_RATIO } from "@/lib/readability"

const UNDER = [
  [0, 0, 0],
  [255, 255, 255],
]

/** The weakest contrast the words have, over the darkest and the brightest picture there can be. */
function weakest(colour: string, { band, strength }: Pick<AlertLook, "band" | "strength">) {
  const words = luminance(...parseColour(colour))
  const solid = parseColour(band)
  const share = strength / 100
  return Math.min(
    ...UNDER.map((under) => {
      const [r, g, b] = solid.map((c, i) => c * share + under[i]! * (1 - share))
      return contrastRatio(words, luminance(r!, g!, b!))
    }),
  )
}

/** What to change when the words are hard to read on their band, or null. */
export function hardToRead(look: Pick<AlertLook, "colour" | "band" | "strength">): string | null {
  if (weakest(look.colour, look) >= READABLE_RATIO) return null
  const better = [
    ["black", "#000000"],
    ["white", "#ffffff"],
  ].find(([, colour]) => weakest(colour!, look) >= READABLE_RATIO)
  return `Hard to read from the back. ${better ? `Try ${better[0]} words.` : "Make the band stronger."}`
}
