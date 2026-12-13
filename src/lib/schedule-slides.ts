import type { ScheduleItem, ScheduleSlide } from "@/types/schedule"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { translationAbbrev } from "@/hooks/use-broadcast"
import { buildSongSlides, songSlideRules } from "@/lib/song-slides"
import { outputSlides } from "@/lib/flatten-slide"
import { paginatePassage } from "@/lib/passage-reflow"
import { verseReflowConfig, makeVerseMeasurer } from "@/lib/measure-canvas"
import { formatPassageReference } from "@/lib/reference-parser"

interface PassageSpan {
  start: number
  end: number
}

const passageSpans = new WeakMap<VerseRenderData, PassageSpan>()

export function passageSpan(frame: VerseRenderData): PassageSpan | undefined {
  return passageSpans.get(frame)
}

function scriptureSlides(slides: ScheduleSlide[]): ScheduleSlide[] {
  let start = 0
  for (const { render } of slides) {
    const end = render.segments.reduce(
      (offset, segment) => offset + segment.text.replace(/\s/g, "").length,
      start,
    )
    passageSpans.set(render, { start, end })
    start = end
  }
  return slides
}

/**
 * Expand a schedule item into its ordered slides. This is the only place that
 * knows how each item kind maps to slides:
 *   - scripture → one slide (the verse)
 *   - song      → the song theme's slides: an optional title slide, then one
 *                 slide per section, or per few lines when the theme splits them
 *   - media     → one slide (image/video; empty text layer + media)
 * Each slide carries a generic `VerseRenderData`, so the renderer needs no
 * knowledge of item kinds.
 */
export function slidesForItem(
  item: ScheduleItem,
  scriptureTheme?: BroadcastTheme,
  songTheme?: BroadcastTheme | null,
): ScheduleSlide[] {
  if (item.kind === "scripture") {
    // Label the words with the translation they are in.
    const tr = translationAbbrev(item.verses[0]?.translation_id, item.translation)
    const withTr = (ref: string) => (tr ? `${ref} (${tr})` : ref)

    // With no theme context or an empty passage, the whole passage is one slide.
    if (!scriptureTheme || item.verses.length === 0) {
      return scriptureSlides([
        {
          id: item.id,
          label: item.reference,
          render: {
            reference: withTr(item.reference),
            segments: item.verses.map((vs) => ({ verseNumber: vs.verse, text: vs.text })),
          },
        },
      ])
    }

    // Paginate the passage against the scripture theme, breaking on verses.
    const cfg = verseReflowConfig(scriptureTheme)
    const measure = makeVerseMeasurer(scriptureTheme, cfg.boxWidth)
    const pages = paginatePassage(item.verses, cfg, measure)

    return scriptureSlides(
      pages.map((page, idx) => {
        const pageVerses = item.verses.filter(
          (vs) => vs.verse >= page.startVerse && vs.verse <= page.endVerse,
        )
        const subRef = pageVerses.length > 0 ? formatPassageReference(pageVerses) : item.reference
        return {
          id: pages.length > 1 ? `${item.id}:${idx}` : item.id,
          label: subRef,
          render: { reference: withTr(subRef), segments: page.segments },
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
    return outputSlides(item.slides, item.master).map((slide, idx) => ({
      id: `${item.id}:${idx}`,
      label: `Slide ${idx + 1}`,
      render: { reference: item.title, segments: [] },
      slide,
    }))
  }

  const songSummary = {
    id: item.songId,
    number: item.number,
    title: item.title,
    collection: "",
    hymnalSlug: item.hymnalSlug ?? "sda",
  }
  // Mode and pairing come from the item snapshot taken at add or cue time.
  // Nothing fetches the sibling here, so deleting it can't break the output.
  return buildSongSlides(
    {
      song: songSummary,
      sections: item.sections,
      id: item.id,
      mode: item.displayMode ?? "primary",
      paired: item.pairedSections ?? undefined,
    },
    songSlideRules(songTheme),
  )
}
