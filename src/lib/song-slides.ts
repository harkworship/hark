/**
 * The slides of one hymn. The Song designer's strip, the Songs panel, the
 * schedule's slide strip, the Program count and the output all build them
 * here, so Next and Previous step through exactly what the strip shows.
 */
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { SongSection, SongSummary } from "@/types/song"
import { bilingualRenderData, type HymnDisplayMode } from "@/lib/hymn-pairing"
import { breakCost, cheapestCuts, UNEVEN } from "@/lib/passage-reflow"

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
 * too long for the screen, and the section goes onto the fewest even parts,
 * split at its own line breaks, whose words all fit. A line too long for a
 * slide on its own, such as on a lower third at a big Word size, is cut into
 * pieces the same way, after a comma or a clause where it can.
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
    if (fits) {
      const fitsPart = (part: Part) => fits(partRender(src, section, paired, mode, part))
      const most = countOf(1)
      for (let count = least + 1; count <= most && !parts.every(fitsPart); count++) {
        parts = evenParts(section, paired, mode, count)
      }
      // Past one line a slide, the line itself is cut. Both languages at once
      // keep their lines side by side, so they shrink instead, as does a
      // line that runs over even with one word a slide.
      if (!(mode === "both" && paired)) {
        parts = parts.flatMap((part) =>
          fitsPart(part) ? [part] : (cutLine(part, mode, fitsPart) ?? [part]),
        )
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
 * The fewest pieces a part's line cuts into whose words all fit, close in
 * length. A piece ends on a comma or a clause where that leaves every piece
 * fitting. Null when a word on its own runs over.
 */
function cutLine(
  part: Part,
  mode: HymnDisplayMode,
  fitsPart: (part: Part) => boolean,
): Part[] | null {
  const theirs = mode === "secondary" && part.theirs !== null
  const words = (theirs ? part.theirs! : part.mine).split(/\s+/).filter(Boolean)
  const n = words.length
  const piece = (from: number, to: number, i: number): Part => {
    const text = words.slice(from, to).join(" ")
    const key = `${part.key}/${i}`
    return theirs ? { ...part, key, theirs: text } : { ...part, key, mine: text }
  }
  const longest = words.reduce((a, word, i) => (word.length > words[a]!.length ? i : a), 0)
  if (n < 2 || !fitsPart(piece(longest, longest + 1, 0))) return null
  // Each piece takes as many words as fit. More words never fit where fewer
  // don't, so no cut has fewer pieces, and it costs about one measurement a
  // word, however long the line.
  const greedy = [0]
  while (greedy[greedy.length - 1]! < n) {
    const from = greedy[greedy.length - 1]!
    let to = from + 1
    while (to < n && fitsPart(piece(from, to + 1, 0))) to++
    greedy.push(to)
  }
  const fewest = greedy.length - 1
  // No piece needs more words than the most greedy took, since the greedy
  // pieces are already a cut that short. It keeps the search small.
  const most = Math.max(...greedy.slice(1).map((to, i) => to - greedy[i]!))
  // Characters up to each word, so pieces come out close in drawn length.
  const at = [0]
  for (const word of words) at.push(at[at.length - 1]! + word.length + 1)
  // Pieces as even as that count, or one more, allows. Past that the greedy
  // pieces stand, since trying every count froze Hark on a long line.
  for (const count of [fewest, fewest + 1]) {
    if (count < 2 || count > n) continue
    const even = at[n]! / count
    for (const breaks of [true, false]) {
      const cuts = cheapestCuts(n, count, most, (from, to) => {
        const off = (at[to]! - at[from]! - even) / even
        return UNEVEN * off * off + (breaks && to < n ? breakCost(words[to - 1]!) : 0)
      })
      // The longest piece is the likeliest to run over, so it's tried first.
      const order = cuts.slice(1).map((to, i) => ({ i, size: at[to]! - at[cuts[i]!]! }))
      order.sort((a, b) => b.size - a.size)
      if (order.every(({ i }) => fitsPart(piece(cuts[i]!, cuts[i + 1]!, i)))) {
        return cuts.slice(1).map((to, i) => piece(cuts[i]!, to, i))
      }
    }
  }
  return greedy.slice(1).map((to, i) => piece(greedy[i]!, to, i))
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
