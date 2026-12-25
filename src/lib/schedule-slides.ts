import type { ScheduleItem, ScheduleSlide, SongScheduleItem } from "@/types/schedule"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { translationAbbrev } from "@/lib/verse-item"
import type { Verse } from "@/types/bible"
import { buildSongSlides, songSlideRules } from "@/lib/song-slides"
import { outputSlides } from "@/lib/flatten-slide"
import { paginatePassage, type VersePage } from "@/lib/passage-reflow"
import {
  fontGeneration,
  makeAcrossSize,
  makeSongFits,
  makeVerseMeasurer,
  verseReflowConfig,
} from "@/lib/measure-canvas"
import { formatPassageReference } from "@/lib/reference-parser"
import { adaptThemeToScreen, stageKey, type ScreenSize } from "@/lib/screen-geometry"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * Which of a passage's or hymn's words a slide shows, counted in letters from
 * its start, spaces left out. A split at another size or screen shape counts
 * the same words the same way, so a frame put up before the split still says
 * which words the room saw. A hymn showing two languages counts each apart,
 * since the two split at different lines.
 */
export interface WordSpan {
  /** The schedule item the slide belongs to. */
  item: string
  start: number
  end: number
  /** The second language's words, or 0 to 0 when the slide shows one. */
  start2: number
  end2: number
}

/** Whether two spans hold the same words. */
export function sameSpan(a: WordSpan, b: WordSpan): boolean {
  return a.start === b.start && a.end === b.end && a.start2 === b.start2 && a.end2 === b.end2
}

const wordSpans = new WeakMap<VerseRenderData, WordSpan>()

/** The words a passage or hymn slide shows. Undefined for a title slide and anything else. */
export function wordSpan(frame: VerseRenderData): WordSpan | undefined {
  return wordSpans.get(frame)
}

const letters = (segments: { text: string }[] | undefined) =>
  (segments ?? []).reduce((n, segment) => n + segment.text.replace(/\s/g, "").length, 0)

/** Note the words each slide shows, in each language when a hymn shows two. */
function withSpans(item: string, slides: ScheduleSlide[]): ScheduleSlide[] {
  let start = 0
  let start2 = 0
  for (const { render } of slides) {
    if (render.song?.kind === "title") continue
    const end = start + letters(render.segments)
    const end2 = start2 + letters(render.secondary?.segments)
    wordSpans.set(render, { item, start, end, start2, end2 })
    start = end
    start2 = end2
  }
  return slides
}

/** The main screen's size. Passages and hymns split for its shape. */
export function mainScreen(): ScreenSize | undefined {
  return useOutputStore.getState().monitor?.size
}

/** What a passage or hymn is split for, besides its theme. */
export interface SlideFit {
  /** The main screen's size, or undefined for the theme's own canvas. */
  screen: ScreenSize | undefined
  /** Keep words large: words stay at the theme's size and what doesn't fit
   *  goes to the next slide. Off, they shrink to three quarters first. */
  large: boolean
  /** How big the words draw, as a share of the theme's size. 1 when absent. */
  size?: number
}

/** The fit the room sees now: the main screen and the Keep words large and Word size settings. */
export function currentFit(): SlideFit {
  const { keepWordsLarge, wordSize } = useSettingsStore.getState()
  return { screen: mainScreen(), large: keepWordsLarge, size: wordSize / 100 }
}

/** Whether two fits split slides the same way. */
export function sameFit(a: SlideFit, b: SlideFit): boolean {
  return (
    a.large === b.large &&
    (a.size ?? 1) === (b.size ?? 1) &&
    stageKey(a.screen) === stageKey(b.screen)
  )
}

const shaped = new WeakMap<BroadcastTheme, Map<string, BroadcastTheme>>()
/** Shapes kept per theme: scripture asks at the Word size and hymns at 1,
 * on the screen now and the one before. */
const SHAPES_KEPT = 4

/**
 * A theme as a screen of `size` draws it, with its words `words` times their
 * size. The same object comes back for the same theme, shape and word size,
 * so measurements made against it are reused. With no main screen known yet,
 * the theme's own canvas.
 */
export function themeForScreen(
  theme: BroadcastTheme,
  size: ScreenSize | undefined,
  words = 1,
): BroadcastTheme {
  if (!size && words === 1) return theme
  const key = `${size ? stageKey(size) : ""}|${words}`
  let kept = shaped.get(theme)
  const hit = kept?.get(key)
  if (hit) return hit
  const fitted = size ? adaptThemeToScreen(theme, size) : theme
  const out =
    words === 1
      ? fitted
      : {
          ...fitted,
          verseText: { ...fitted.verseText, fontSize: fitted.verseText.fontSize * words },
        }
  if (!kept) shaped.set(theme, (kept = new Map<string, BroadcastTheme>()))
  if (kept.size >= SHAPES_KEPT) kept.delete(kept.keys().next().value!)
  kept.set(key, out)
  return out
}

/** Render data drawn `scale` times its theme's word size, unchanged at 1. */
function scaled(render: VerseRenderData, scale: number): VerseRenderData {
  return scale === 1 ? render : { ...render, textScale: scale }
}

/** A passage's pages, kept per verse list for the theme and floor they were split by. */
const pageCache = new WeakMap<
  Verse[],
  { theme: BroadcastTheme; large: boolean; fonts: number; pages: VersePage[] }
>()

function passagePages(verses: Verse[], theme: BroadcastTheme, large: boolean): VersePage[] {
  const fonts = fontGeneration()
  const hit = pageCache.get(verses)
  if (hit?.theme === theme && hit.large === large && hit.fonts === fonts) return hit.pages
  const cfg = verseReflowConfig(theme, large)
  const pages = paginatePassage(
    verses,
    cfg,
    makeVerseMeasurer(theme, cfg.boxWidth),
    makeAcrossSize(theme, cfg.boxWidth),
  )
  pageCache.set(verses, { theme, large, fonts, pages })
  return pages
}

/**
 * Expand a schedule item into its ordered slides. This is the only place that
 * knows how each item kind maps to slides:
 *   - scripture → the passage in pages that fit the scripture theme on the
 *                 main screen, split between verses or, for a long verse,
 *                 into parts of whole lines
 *   - song      → the song theme's slides: an optional title slide, then one
 *                 slide per section, or per few lines when the theme splits
 *                 them or a section is too long to read on the main screen
 *   - media     → one slide (image/video; empty text layer + media)
 * Each slide carries a generic `VerseRenderData`, so the renderer needs no
 * knowledge of item kinds. `fit` defaults to the main screen and the Keep
 * words large setting, so the strip, Take, the stage display and the remote
 * all get the same slides.
 */
export function slidesForItem(
  item: ScheduleItem,
  scriptureTheme?: BroadcastTheme,
  songTheme?: BroadcastTheme | null,
  fit: SlideFit = currentFit(),
): ScheduleSlide[] {
  if (item.kind === "scripture") {
    // Label the words with the translation they are in.
    const tr = translationAbbrev(item.verses[0]?.translation_id, item.translation)
    const withTr = (ref: string) => (tr ? `${ref} (${tr})` : ref)

    const words = fit.size ?? 1
    // With no theme context or an empty passage, the whole passage is one slide.
    if (!scriptureTheme || item.verses.length === 0) {
      return withSpans(item.id, [
        {
          id: item.id,
          label: item.reference,
          render: scaled(
            {
              reference: withTr(item.reference),
              segments: item.verses.map((vs) => ({ verseNumber: vs.verse, text: vs.text })),
            },
            words,
          ),
        },
      ])
    }

    // Paginate the passage against the scripture theme as the main screen draws it.
    const pages = passagePages(
      item.verses,
      themeForScreen(scriptureTheme, fit.screen, words),
      fit.large,
    )

    return withSpans(
      item.id,
      pages.map((page, idx) => {
        const pageVerses = item.verses.filter(
          (vs) => vs.verse >= page.startVerse && vs.verse <= page.endVerse,
        )
        const subRef = pageVerses.length > 0 ? formatPassageReference(pageVerses) : item.reference
        return {
          id: pages.length > 1 ? `${item.id}:${idx}` : item.id,
          label: subRef,
          render: scaled(
            { reference: withTr(subRef), segments: page.segments },
            words * (page.textScale ?? 1),
          ),
        }
      }),
    )
  }

  if (item.kind === "media") {
    return [
      {
        id: item.id,
        label: item.media.kind,
        render: { reference: item.media.name, segments: [] },
        media: item.media,
      },
    ]
  }

  if (item.kind === "presentation") {
    // Hidden slides never air, even from an item saved before they were hidden.
    return outputSlides(item.slides, item.master, item.size).map((slide, idx) => ({
      id: `${item.id}:${idx}`,
      label: `Slide ${idx + 1}`,
      render: { reference: item.title, segments: [] },
      slide,
    }))
  }

  return withSpans(item.id, [...hymnSlides(item, songTheme, fit)])
}

/** A hymn's slides, kept per item for the theme, fit and fonts they were split by. */
const hymnCache = new WeakMap<
  ScheduleItem,
  { theme: BroadcastTheme | null | undefined; fit: string; fonts: number; slides: ScheduleSlide[] }
>()

function hymnSlides(
  item: SongScheduleItem,
  songTheme: BroadcastTheme | null | undefined,
  fit: SlideFit,
): ScheduleSlide[] {
  // Measuring every part again on each Next or strip render costs more than
  // a step should, so the split is kept until something it depends on moves.
  const words = fit.size ?? 1
  const key = `${stageKey(fit.screen)}|${fit.large}|${words}`
  const fonts = fontGeneration()
  const hit = hymnCache.get(item)
  if (hit && hit.theme === songTheme && hit.fit === key && hit.fonts === fonts) return hit.slides
  const songSummary = {
    id: item.songId,
    number: item.number,
    title: item.title,
    collection: "",
    hymnalSlug: item.hymnalSlug ?? "sda",
  }
  // Mode and pairing come from the item snapshot taken at add or cue time.
  // Nothing fetches the sibling here, so deleting it can't break the output.
  // The parts split for the bigger words, then carry the size to the screens.
  const built = buildSongSlides(
    {
      song: songSummary,
      sections: item.sections,
      id: item.id,
      mode: item.displayMode ?? "primary",
      paired: item.pairedSections ?? undefined,
    },
    songSlideRules(songTheme),
    songTheme ? makeSongFits(themeForScreen(songTheme, fit.screen), fit.large, words) : undefined,
  )
  const slides =
    words === 1
      ? built
      : built.map((slide) =>
          slide.render.song?.kind === "title"
            ? slide
            : { ...slide, render: scaled(slide.render, words) },
        )
  hymnCache.set(item, { theme: songTheme, fit: key, fonts, slides })
  return slides
}
