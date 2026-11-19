/**
 * The slides of one hymn. The Song designer's strip, the Songs panel, the
 * schedule's slide strip, the Program count and the output all build them
 * here, so Next and Previous step through exactly what the strip shows.
 */
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { SongSection, SongSummary } from "@/types/song"
import { bilingualRenderData, type HymnDisplayMode } from "@/lib/hymn-pairing"

/** The slide settings a song theme keeps. */
export interface SongSlideRules {
  /** A first slide with the hymn number and title. */
  titleSlide: boolean
  /** Split a section into slides of at most this many lines. Null keeps each section whole. */
  linesPerSlide: number | null
}

/** Today's slides: no title slide and one slide per section. */
export const PLAIN_RULES: SongSlideRules = { titleSlide: false, linesPerSlide: null }

/** The choices the Slide settings offer. */
export const LINES_PER_SLIDE: (number | null)[] = [2, 4, null]

export interface SongSlide {
  id: string
  /** The section this slide shows part of, or -1 for the title slide. */
  section: number
  /** "Title", "Verse 1", "Verse 1a", "Chorus b". */
  label: string
  render: VerseRenderData
}

export interface SongSlideSource {
  song: SongSummary
  sections: SongSection[]
  /** Prefix for slide ids. */
  id: string
  mode?: HymnDisplayMode
  /** The sibling section paired with each section, by index. */
  paired?: (SongSection | null)[]
  /** A words and music line for the footer. */
  credit?: string
}

/** "Title slide on · Footer on · 2 lines max". */
export function slideSettingsLine(
  titleSlide: boolean,
  footer: boolean,
  lines: number | null,
): string {
  return [
    `Title slide ${titleSlide ? "on" : "off"}`,
    `Footer ${footer ? "on" : "off"}`,
    lines ? `${lines} lines max` : "No line limit",
  ].join(" · ")
}

/** The slide rules a theme keeps. A theme without them keeps today's slides. */
export function songSlideRules(theme: BroadcastTheme | null | undefined): SongSlideRules {
  const s = theme?.song
  if (!s) return PLAIN_RULES
  return { titleSlide: s.titleSlide ?? false, linesPerSlide: s.linesPerSlide ?? null }
}

/** A section's lines, without blank lines at the start or end. */
function linesOf(text: string): string[] {
  const lines = text.split("\n")
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  return lines
}

/**
 * Split lines into `count` chunks at line breaks. Earlier chunks take the
 * extra line, so 5 lines in 2s become 2, 2, 1 and 6 lines in 4s become 3, 3.
 */
export function chunkLines(lines: string[], count: number): string[][] {
  const out: string[][] = []
  let at = 0
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((lines.length - at) / (count - i))
    out.push(lines.slice(at, at + size))
    at += size
  }
  return out
}

/** How many slides a section takes under a line limit. */
function partsOf(text: string, max: number | null): number {
  if (!max || max < 1) return 1
  return Math.max(1, Math.ceil(linesOf(text).length / max))
}

/** "Verse 1" part 0 is "Verse 1a". "Chorus" part 1 is "Chorus b". */
export function partLabel(label: string, part: number): string {
  const letter = String.fromCharCode(97 + (part % 26))
  return /\d$/.test(label) ? `${label}${letter}` : `${label} ${letter}`
}

/** The title slide's words: the hymn number and title in the title style. */
export function titleRender(song: SongSummary, credit?: string): VerseRenderData {
  const numberPart = song.number != null ? ` · #${song.number}` : ""
  return {
    reference: `${song.title}${numberPart}`,
    segments: [],
    song: {
      kind: "title",
      label: "Title",
      title: song.title,
      number: song.number,
      ...(credit ? { credit } : {}),
    },
  }
}

/** Build a hymn's slides from its sections and the theme's slide rules. */
export function buildSongSlides(src: SongSlideSource, rules: SongSlideRules): SongSlide[] {
  const mode = src.mode ?? "primary"
  const slides: SongSlide[] = []
  if (rules.titleSlide) {
    slides.push({
      id: `${src.id}:title`,
      section: -1,
      label: "Title",
      render: titleRender(src.song, src.credit),
    })
  }
  src.sections.forEach((section, idx) => {
    const paired = src.paired?.[idx] ?? null
    // Count from the words on show. With both languages, the longer one sets
    // the count, so neither runs over the limit.
    const mineParts = partsOf(section.text, rules.linesPerSlide)
    const theirParts = paired ? partsOf(paired.text, rules.linesPerSlide) : 0
    const count = !paired
      ? mineParts
      : mode === "secondary"
        ? theirParts
        : mode === "both"
          ? Math.max(mineParts, theirParts)
          : mineParts
    if (count === 1) {
      const render = bilingualRenderData(src.song, section, mode, paired)
      if (src.credit && render.song) render.song = { ...render.song, credit: src.credit }
      slides.push({ id: `${src.id}:${idx}`, section: idx, label: section.label, render })
      return
    }
    const mine = chunkLines(linesOf(section.text), count)
    const theirs = paired ? chunkLines(linesOf(paired.text), count) : null
    // Parts with nothing to show are left out, so a short side never makes a blank slide.
    const words = (lines: string[] | undefined) => !!lines?.some((l) => l.trim())
    const shows = (part: number) =>
      mode === "secondary" && theirs
        ? words(theirs[part])
        : mode === "both" && theirs
          ? words(mine[part]) || words(theirs[part])
          : words(mine[part])
    let shown = 0
    mine.forEach((lines, part) => {
      if (!shows(part)) return
      // Letters run on without gaps. The id keeps the part, so a slide keeps its id.
      const label = partLabel(section.label, shown++)
      const piece = { ...section, label, text: lines.join("\n") }
      const other = paired && theirs ? { ...paired, text: theirs[part].join("\n") } : null
      const render = bilingualRenderData(src.song, piece, mode, other)
      if (src.credit && render.song) render.song = { ...render.song, credit: src.credit }
      slides.push({ id: `${src.id}:${idx}:${part}`, section: idx, label, render })
    })
  })
  return slides
}

/** The first slide that shows a section, for jumping to a section from a list. */
export function slideOfSection(slides: { section?: number }[], section: number): number {
  const i = slides.findIndex((s) => s.section === section)
  return i < 0 ? 0 : i
}
