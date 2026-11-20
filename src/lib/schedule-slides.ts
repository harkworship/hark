import type { ScheduleItem, ScheduleSlide } from "@/types/schedule"
import type { BroadcastTheme } from "@/types/broadcast"
import { translationAbbrev } from "@/hooks/use-broadcast"
import { bilingualRenderData } from "@/lib/hymn-pairing"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { paginatePassage } from "@/lib/passage-reflow"
import { verseReflowConfig, makeVerseMeasurer } from "@/lib/measure-canvas"
import { formatPassageReference } from "@/lib/reference-parser"

/**
 * Expand a schedule item into its ordered slides. This is the only place that
 * knows how each item kind maps to slides:
 *   - scripture → one slide (the verse)
 *   - song      → one slide per section (Verse 1, Chorus, …)
 *   - media     → one slide (image/video; empty text layer + media)
 * Each slide carries a generic `VerseRenderData`, so the renderer needs no
 * knowledge of item kinds.
 */
export function slidesForItem(
  item: ScheduleItem,
  scriptureTheme?: BroadcastTheme,
): ScheduleSlide[] {
  if (item.kind === "scripture") {
    // Label the words with the translation they are in.
    const tr = translationAbbrev(item.verses[0]?.translation_id)
    const withTr = (ref: string) => (tr ? `${ref} (${tr})` : ref)

    // With no theme context or an empty passage, the whole passage is one slide.
    if (!scriptureTheme || item.verses.length === 0) {
      return [
        {
          id: item.id,
          label: item.reference,
          render: {
            reference: withTr(item.reference),
            segments: item.verses.map((vs) => ({ verseNumber: vs.verse, text: vs.text })),
          },
        },
      ]
    }

    // Paginate the passage against the scripture theme, breaking on verses.
    const cfg = verseReflowConfig(scriptureTheme)
    const measure = makeVerseMeasurer(scriptureTheme, cfg.boxWidth)
    const pages = paginatePassage(item.verses, cfg, measure)

    return pages.map((page, idx) => {
      const pageVerses = item.verses.filter(
        (vs) => vs.verse >= page.startVerse && vs.verse <= page.endVerse,
      )
      const subRef = pageVerses.length > 0 ? formatPassageReference(pageVerses) : item.reference
      return {
        id: pages.length > 1 ? `${item.id}:${idx}` : item.id,
        label: subRef,
        render: { reference: withTr(subRef), segments: page.segments },
      }
    })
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
    return item.slides.map((slide, idx) => ({
      id: `${item.id}:${idx}`,
      label: `Slide ${idx + 1}`,
      render: { reference: item.title, segments: [] },
      // Use the master's transition as the slide's fallback, so the live output
      // animates each slide with its own spec or the master's.
      slide: {
        ...flattenForDisplay(slide, item.master),
        transition: slide.transition ?? item.master.transition,
      },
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
  const mode = item.displayMode ?? "primary"
  return item.sections.map((section, idx) => ({
    id: `${item.id}:${idx}`,
    label: section.label,
    render: bilingualRenderData(songSummary, section, mode, item.pairedSections?.[idx] ?? null),
  }))
}
