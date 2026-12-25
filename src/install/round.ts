import mark from "./mark.svg"

export const ART = { mark, photo: "/kits/luminist/hero.webp" }

// Verse, hymn, slides, phone, and round again, in steps of 130 ms. A word takes two.
export const ROUND = [
  ...Array.from({ length: 18 }, (_, beat) => `VERSE_${Math.floor(beat / 2) + 1}`),
  ...Array<string>(17).fill("VERSE_FOUND"),
  ...Array.from({ length: 16 }, (_, beat) => `HYMN_${Math.floor(beat / 2) + 1}`),
  ...Array<string>(17).fill("HYMN_FOUND"),
  ...Array<string>(20).fill("SLIDES"),
  ...Array<string>(22).fill("PHONE"),
]

const FONTS = [
  "600 22px 'Barlow Condensed'",
  "600 15px 'Inter Variable'",
  "400 18px 'Source Serif 4 Variable'",
  "700 60px 'Cormorant Garamond'",
  "italic 700 19px 'Cormorant Garamond'",
]

/** Gets the scenes' pictures and fonts ready, so none starts without them. */
export function loadArt() {
  // Not decode(): on Linux it never answers for the photo.
  const pictures = Object.values(ART).map(
    (src) =>
      new Promise((ready) => {
        const picture = new Image()
        picture.onload = picture.onerror = ready
        picture.src = src
      }),
  )
  return Promise.allSettled([...pictures, ...FONTS.map((font) => document.fonts.load(font))])
}
