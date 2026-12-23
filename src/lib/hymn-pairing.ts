import type { SongSection, SongSummary } from "@/types/song"
import type { VerseRenderData } from "@/types/broadcast"

/**
 * Build the renderer payload for one song section. The whole stanza is one
 * segment whose `text` keeps its original `\n` line breaks, which the verse
 * renderer treats as hard breaks (see `wrapText`). Hymns get no verse numbers.
 * `song` tells the output which section this is, so a chorus can take the
 * chorus style.
 *
 * This lives in a pure lib instead of `search/songs.ts` so lib code like
 * `schedule-slides` never imports from a step above.
 */
export function sectionToRenderData(song: SongSummary, section: SongSection): VerseRenderData {
  const numberPart = song.number != null ? ` · #${song.number}` : ""
  return {
    reference: `${song.title}${numberPart} · ${section.label}`,
    segments: [{ text: section.text }],
    song: {
      kind: String(section.kind),
      label: section.label,
      title: song.title,
      number: song.number,
    },
  }
}

/**
 * Collapse a section kind into the bucket it pairs within. Choruses and
 * refrains play the same role across the two hymnals (one may label the
 * repeated stanza "Chorus", the other "Refrain"), so they share a bucket.
 * Verses share a bucket. Everything else pairs only within its own raw kind.
 */
function bucket(kind: SongSection["kind"]): string {
  if (kind === "chorus" || kind === "refrain") return "chorus"
  if (kind === "verse") return "verse"
  return kind
}

/**
 * Pair a primary song's sections with a sibling's, the same hymn in the other
 * language of the family. Within each bucket the nth primary section pairs
 * with the nth sibling section of that bucket. A primary section with no
 * sibling counterpart gets `paired: null`.
 *
 * The result has exactly one entry per primary section, in the primary's
 * original order. Each sibling section is used at most once.
 */
export function pairSections(
  primary: SongSection[],
  sibling: SongSection[],
): { primary: SongSection; paired: SongSection | null }[] {
  // Sibling sections grouped by bucket, preserving order; consumed front-to-back.
  const siblingByBucket = new Map<string, SongSection[]>()
  for (const s of sibling) {
    const b = bucket(s.kind)
    const list = siblingByBucket.get(b)
    if (list) list.push(s)
    else siblingByBucket.set(b, [s])
  }

  // How many of each bucket we've already matched from the primary side.
  const taken = new Map<string, number>()

  return primary.map((section) => {
    const b = bucket(section.kind)
    const idx = taken.get(b) ?? 0
    taken.set(b, idx + 1)
    const candidates = siblingByBucket.get(b)
    const paired = candidates?.[idx] ?? null
    return { primary: section, paired }
  })
}

/** Which language(s) of a paired hymn to show on the live output. */
export type HymnDisplayMode = "primary" | "secondary" | "both"

/**
 * Build the renderer payload for one section honoring the bilingual display
 * mode and the pre-computed sibling pairing for that section.
 *
 * - "primary" shows the open song's text and reference only, the same as
 *   `sectionToRenderData`.
 * - "secondary" shows the sibling stanza as the main text but keeps the
 *   original song's reference line. Hymn numbers match across a family, so
 *   "Title · #N · Verse 1" stays accurate while the words switch language.
 *   That surprises the operator least. Falls back to the primary text when the
 *   section has no sibling counterpart.
 * - "both" shows the primary text plus a muted `secondary` block with the
 *   sibling stanza and its label. With no counterpart it shows primary only.
 */
export function bilingualRenderData(
  song: SongSummary,
  section: SongSection,
  mode: HymnDisplayMode,
  pairedSection: SongSection | null,
): VerseRenderData {
  const base = sectionToRenderData(song, section)

  if (mode === "secondary" && pairedSection) {
    // Sibling words, original reference (numbers are shared across the family).
    return { ...base, segments: [{ text: pairedSection.text }] }
  }

  if (mode === "both" && pairedSection) {
    return {
      ...base,
      secondary: {
        segments: [{ text: pairedSection.text }],
        label: pairedSection.label,
      },
    }
  }

  // "primary", or any mode with no sibling counterpart, shows primary only.
  return base
}
