import type { SongSection, SongSummary } from "@/types/song"
import type { VerseRenderData } from "@/types/broadcast"

/**
 * Build the renderer payload for one song section. The whole stanza is one
 * segment whose `text` keeps its original `\n` line breaks — the verse renderer
 * honors those as hard breaks (see `wrapText`). No verse numbers for hymns.
 *
 * Lives here (a pure lib) rather than in `use-songs` so lib code
 * (`schedule-slides`, this module) never has to import a hook.
 */
export function sectionToRenderData(
  song: SongSummary,
  section: SongSection,
): VerseRenderData {
  const numberPart = song.number != null ? ` · #${song.number}` : ""
  return {
    reference: `${song.title}${numberPart} · ${section.label}`,
    segments: [{ text: section.text }],
  }
}

/**
 * Collapse a section kind into the bucket it pairs within. Choruses and
 * refrains are the same musical role across the two hymnals (one may label the
 * repeated stanza "Chorus", the other "Refrain"), so they share a bucket;
 * verses share a bucket; everything else pairs only within its own raw kind.
 */
function bucket(kind: SongSection["kind"]): string {
  if (kind === "chorus" || kind === "refrain") return "chorus"
  if (kind === "verse") return "verse"
  return kind
}

/**
 * Kind-aware ordinal pairing of a primary song's sections with a sibling's
 * (the same hymn in the other language of the family). Within each bucket the
 * nth primary section pairs with the nth sibling section of that bucket; a
 * primary section with no sibling counterpart gets `paired: null`.
 *
 * Invariants: the result has exactly one entry per primary section, in the
 * primary's original order. Each sibling section is consumed at most once.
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
 * - "primary": the open song's text/reference only (identical to
 *   `sectionToRenderData`).
 * - "secondary": show the SIBLING stanza as the main text but keep the ORIGINAL
 *   song's reference line. Hymn numbers match across a family, so "Title · #N ·
 *   Verse 1" stays accurate while the words switch language — least surprising
 *   for the operator who picked the song. Falls back to the primary text when
 *   the section has no sibling counterpart.
 * - "both": primary text plus a muted `secondary` block carrying the sibling
 *   stanza (and its label). With no counterpart this degrades to primary only.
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

  // "primary", or any mode with no sibling counterpart → primary only.
  return base
}
