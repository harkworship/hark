import type { VerseRenderData } from "@/types/broadcast"

/** The verses the Theme Studio tries a theme with: a usual one, a long one and a short one. */
export interface Sample {
  id: string
  /** Short name for status lines and banners. */
  name: string
  /** The switcher label. */
  chip: string
  verse: VerseRenderData
  /** On a hymn slide, the section it shows part of. -1 is the title slide. */
  section?: number
}

export const SAMPLES: Sample[] = [
  {
    id: "john-3-16",
    name: "John 3:16",
    chip: "John 3:16",
    verse: {
      reference: "John 3:16 · KJV",
      segments: [
        {
          verseNumber: 16,
          text: "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.",
        },
      ],
    },
  },
  {
    id: "psalm-23",
    name: "Psalm 23",
    chip: "Psalm 23 (long)",
    verse: {
      reference: "Psalm 23:1-4 · KJV",
      segments: [
        { verseNumber: 1, text: "The LORD is my shepherd; I shall not want." },
        {
          verseNumber: 2,
          text: "He maketh me to lie down in green pastures: he leadeth me beside the still waters.",
        },
        {
          verseNumber: 3,
          text: "He restoreth my soul: he leadeth me in the paths of righteousness for his name's sake.",
        },
        {
          verseNumber: 4,
          text: "Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me; thy rod and thy staff they comfort me.",
        },
      ],
    },
  },
  {
    id: "john-11-35",
    name: "John 11:35",
    chip: "John 11:35 (short)",
    verse: { reference: "John 11:35 · KJV", segments: [{ verseNumber: 35, text: "Jesus wept." }] },
  },
]
