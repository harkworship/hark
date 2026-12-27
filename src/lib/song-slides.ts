/**
 * The slides of one hymn. The Song designer's strip, the Songs panel, the
 * schedule's slide strip, the Program count and the output all build them
 * here, so Next and Previous step through exactly what the strip shows.
 */
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { SongSection, SongSummary } from "@/types/song"
import { bilingualRenderData, type HymnDisplayMode } from "@/lib/hymn-pairing"
import { fewestCuts, WHOLE_PHRASE } from "@/lib/song-breaks"

/** The slide settings a song theme keeps. */
export interface SongSlideRules {
  /** A first slide with the hymn number and title. */
  titleSlide: boolean
  /**
   * Split a section into slides of at most this many lines. Null splits only
   * a section too long to read on one slide, into the fewest even parts.
   */
  linesPerSlide: number | null
}

/**
 * Whether a slide's words fit the screen at a readable size. Without one, a
 * section stays whole, or keeps the theme's line limit.
 */
export type SongSlideFits = (render: VerseRenderData) => boolean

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
    lines ? `${lines} lines max` : "Long parts split to fit",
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
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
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

/**
 * Build a hymn's slides from its sections and the theme's slide rules. The
 * theme's line limit is the most a slide holds. `fits` says when that is still
 * too long for the screen, and the section goes onto the fewest slides whose
 * words all fit, or one more to keep a phrase whole. It splits at its own line
 * breaks, after a sentence or a clause where it can. A line too long for a
 * slide on its own, such as on a lower third at a big Word size, is cut into
 * pieces the same way.
 */
export function buildSongSlides(
  src: SongSlideSource,
  rules: SongSlideRules,
  fits?: SongSlideFits,
): SongSlide[] {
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
    const countOf = (max: number | null) => {
      const mineParts = partsOf(section.text, max)
      const theirParts = paired ? partsOf(paired.text, max) : 0
      return !paired
        ? mineParts
        : mode === "secondary"
          ? theirParts
          : mode === "both"
            ? Math.max(mineParts, theirParts)
            : mineParts
    }
    const least = countOf(rules.linesPerSlide)
    let parts = evenParts(section, paired, mode, least)
    const fitsPart = (part: Part) => fits!(partRender(src, section, paired, mode, part))
    if (fits && !parts.every(fitsPart)) {
      if (mode === "both" && paired) {
        // Both languages at once keep their lines side by side, so past one
        // line a slide they shrink.
        const most = countOf(1)
        for (let count = least + 1; count <= most && !parts.every(fitsPart); count++) {
          parts = evenParts(section, paired, mode, count)
        }
      } else {
        parts = fittingParts(section, paired, mode, rules.linesPerSlide, fitsPart)
      }
    }
    parts.forEach((part, n) => {
      // Letters run on without gaps.
      const label = part.key ? partLabel(section.label, n) : section.label
      slides.push({
        id: `${src.id}:${idx}${part.key}`,
        section: idx,
        label,
        render: partRender(src, section, paired, mode, part, label),
      })
    })
  })
  return slides
}

/** One slide's share of a section, and of the section paired with it. */
interface Part {
  /** Added to the section's slide id, so a slide keeps its id. */
  key: string
  mine: string
  theirs: string | null
}

/**
 * A section in `count` even parts split at line breaks. Parts with nothing to
 * show are left out, so a short side never makes a blank slide.
 */
function evenParts(
  section: SongSection,
  paired: SongSection | null,
  mode: HymnDisplayMode,
  count: number,
): Part[] {
  if (count <= 1) return [{ key: "", mine: section.text, theirs: paired?.text ?? null }]
  const mine = chunkLines(linesOf(section.text), count)
  const theirs = paired ? chunkLines(linesOf(paired.text), count) : null
  const words = (lines: string[] | undefined) => !!lines?.some((l) => l.trim())
  const parts: Part[] = []
  mine.forEach((lines, part) => {
    const shows =
      mode === "secondary" && theirs
        ? words(theirs[part])
        : mode === "both" && theirs
          ? words(lines) || words(theirs[part])
          : words(lines)
    if (!shows) return
    parts.push({
      key: `:${part}`,
      mine: lines.join("\n"),
      theirs: theirs?.[part]!.join("\n") ?? null,
    })
  })
  return parts
}

/**
 * The words on show on the fewest slides that hold them, or one more where the
 * fewest would cut a phrase in two. A line that runs over on its own is cut
 * into pieces that fit, unless a word of it runs over by itself: then it
 * shrinks.
 */
function fittingParts(
  section: SongSection,
  paired: SongSection | null,
  mode: HymnDisplayMode,
  limit: number | null,
  fitsPart: (part: Part) => boolean,
): Part[] {
  const theirs = mode === "secondary" && paired
  const slide = (text: string, key = ""): Part =>
    theirs ? { key, mine: "", theirs: text } : { key, mine: text, theirs: null }
  const holds = (text: string) => fitsPart(slide(text))
  const lines = linesOf(theirs ? paired.text : section.text)
  const cuts = fewestCuts(
    lines,
    () => 1,
    (from, to) => to - from <= (limit || to) && holds(lines.slice(from, to).join("\n")),
    { spare: WHOLE_PHRASE },
  )
  return cuts.slice(1).flatMap((to, i) => {
    const text = lines.slice(cuts[i], to).join("\n")
    const key = cuts.length > 2 ? `:${i}` : ""
    if (!text.trim()) return []
    if (holds(text)) return [slide(text, key)]
    const words = text.split(/\s+/).filter(Boolean)
    const longest = words.reduce((a, word) => (word.length > a.length ? word : a))
    if (words.length < 2 || !holds(longest)) return [slide(text, key)]
    const ends = fewestCuts(
      words,
      (word) => word.length + 1,
      (from, end) => holds(words.slice(from, end).join(" ")),
      { spare: 0 },
    )
    return ends.slice(1).map((end, j) => slide(words.slice(ends[j], end).join(" "), `${key}/${j}`))
  })
}

/** What a part shows, labelled `label`. */
function partRender(
  src: SongSlideSource,
  section: SongSection,
  paired: SongSection | null,
  mode: HymnDisplayMode,
  part: Part,
  label = section.label,
): VerseRenderData {
  const piece = { ...section, label, text: part.mine }
  const other = paired && part.theirs !== null ? { ...paired, text: part.theirs } : null
  const render = bilingualRenderData(src.song, piece, mode, other)
  if (src.credit && render.song) render.song = { ...render.song, credit: src.credit }
  return render
}

/** The first slide that shows a section, for jumping to a section from a list. */
export function slideOfSection(slides: { section?: number }[], section: number): number {
  const i = slides.findIndex((s) => s.section === section)
  return i < 0 ? 0 : i
}
