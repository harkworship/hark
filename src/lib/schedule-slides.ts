import type { ScheduleItem, ScheduleSlide } from "@/types/schedule"
import type { BroadcastTheme } from "@/types/broadcast"
import { currentTranslationAbbrev } from "@/hooks/use-broadcast"
import { bilingualRenderData } from "@/lib/hymn-pairing"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { paginatePassage } from "@/lib/passage-reflow"
import { verseReflowConfig, makeVerseMeasurer } from "@/lib/measure-canvas"
import { formatPassageReference } from "@/lib/reference-parser"

/**
 * Expand a schedule item into its ordered presentable slides. This is the only
 * place that knows how each item kind maps to slides:
 *   - scripture → one slide (the verse)
 *   - song      → one slide per section (Verse 1, Chorus, …)
 *   - media     → one slide (image/video; empty text layer + media)
 * Each slide carries a generic `VerseRenderData`, so the renderer needs no
 * knowledge of item kinds.
 */
export function slidesForItem(item: ScheduleItem, scriptureTheme?: BroadcastTheme): ScheduleSlide[] {
  if (item.kind === "scripture") {
    const tr = currentTranslationAbbrev()
    const withTr = (ref: string) => (tr ? `${ref} (${tr})` : ref)

    // No theme context (or empty passage) → one slide for the whole passage.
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

    // Paginate the passage against the scripture theme: fill, break on verse.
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
      // Fold the master's transition in as the slide's fallback so the live
      // output animates presentation slides per their (slide-or-master) spec.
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
  // Mode + pairing come from the item SNAPSHOT (captured at add/cue), so the
  // bilingual output is deletion-safe — no live sibling fetch here.
  const mode = item.displayMode ?? "primary"
  return item.sections.map((section, idx) => ({
    id: `${item.id}:${idx}`,
    label: section.label,
    render: bilingualRenderData(songSummary, section, mode, item.pairedSections?.[idx] ?? null),
  }))
}
