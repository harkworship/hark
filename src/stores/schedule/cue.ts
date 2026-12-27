/** Cues an item in Preview, and puts one on screen. */
import type { ScheduleItem, ScheduleSlide, Verse } from "@/types"
import { notify } from "@/engine/notify"
import { totalClickSteps } from "@/lib/element-builds"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { itemSlides, currentItem, scriptureTheme, songTheme, themeKindOf } from "./slides"
import { useScheduleStore } from "./store"
import { programSourceKey, liveSteps, programShowsItem } from "./on-screen"

/** Slides of an item as it airs now. */
export function liveSlidesOf(item: ScheduleItem) {
  return itemSlides(item)
}

/**
 * The nearest schedule item after (`dir` 1) or before (`dir` -1) index `from`
 * that has a slide to show. A deck with every slide hidden is passed over.
 */
export function neighborWithSlides(
  items: readonly ScheduleItem[],
  from: number,
  dir: 1 | -1,
): { item: ScheduleItem; slides: ScheduleSlide[] } | null {
  for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
    const slides = liveSlidesOf(items[i]!)
    if (slides.length > 0) return { item: items[i]!, slides }
  }
  return null
}

/**
 * Say why a deck shows nothing. A deck always keeps one slide, so a deck with
 * no slides to show has every slide hidden.
 */
function sayNothingToShow(item: ScheduleItem, slides: unknown[]): void {
  if (item.kind !== "presentation" || slides.length > 0) return
  notify.warn(`Nothing to show from ${item.title}`, {
    id: "deck-all-hidden",
    detail: "Every slide is hidden. Show a slide in the Studio to present it.",
  })
}

/** The sound background can't go up while it is off in Settings. Says so. */
function soundIsOff(item: ScheduleItem): boolean {
  const { soundBackground, setSoundBackground } = useSettingsStore.getState()
  if (item.kind !== "media" || item.media.kind !== "sound" || soundBackground) return false
  notify.warn("Sound background is off", {
    id: "sound-background-off",
    detail: "Nothing changed on screen. Turn it on, then Show.",
    action: { label: "Turn on", run: () => setSoundBackground(true) },
  })
  return true
}

/** Cue an item's slide into Preview on single click. Nothing airs. False when it has no such slide. */
export function cueItem(scheduled: ScheduleItem, index: number): boolean {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  useScheduleStore.getState().setCued(item, index)
  useBroadcastStore
    .getState()
    .setPreview(
      slide?.render ?? null,
      slide?.media ?? null,
      slide?.slide ?? null,
      themeKindOf(item),
    )
  return !!slide
}

/**
 * Move the live program to a slide of an item. Take, stepping the screen,
 * Home and End use this. The slide's click builds wait for their clicks, or
 * all show at once with `built`. False when the item has no such slide.
 */
export function liveGoto(scheduled: ScheduleItem, index: number, built = false): boolean {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  if (!slide || soundIsOff(item)) return false
  useScheduleStore.getState().setLive(item, index)
  useBroadcastStore
    .getState()
    .setProgram(
      slide.render,
      slide.media ?? null,
      slide.slide ?? null,
      themeKindOf(item),
      programSourceKey(item, index),
      built ? totalClickSteps(slide.slide) : 0,
    )
  return true
}

/**
 * Take: put Preview's frame on screen as slide `index` of the cued item. The
 * room sees what the operator checked, with any trim or end setting made in
 * Preview, even if a theme change has split the item differently since.
 * False when the item has no such slide any more.
 */
export function takeCued(scheduled: ScheduleItem, index: number): boolean {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  if (!slides[index]) {
    if (slides.length > 0) {
      notify.warn("Preview is out of date", {
        id: "take-stale",
        detail: "Its item changed after it was cued. Cue it again, then Show.",
      })
    }
    return false
  }
  if (soundIsOff(item)) return false
  const bs = useBroadcastStore.getState()
  useScheduleStore.getState().setLive(item, index)
  bs.setProgram(
    bs.preview,
    bs.previewMedia,
    bs.previewSlide,
    bs.previewKind,
    programSourceKey(item, index),
  )
  return true
}

/**
 * Whether the passage on screen, or held behind Blank, holds this verse in any
 * translation, so the operator can page to it. With `step`, a passage the room
 * sees moves to the slide holding the verse. One held behind Blank stays held.
 */
export function followLivePassage(
  verse: Pick<Verse, "book_number" | "chapter" | "verse">,
  step: boolean,
): boolean {
  const { liveItem, liveSlideIndex } = useScheduleStore.getState()
  if (liveItem?.kind !== "scripture" || liveItem.verses.length < 2) return false
  if (!liveSteps()) return false
  const holds = liveItem.verses.some(
    (v) =>
      v.book_number === verse.book_number && v.chapter === verse.chapter && v.verse === verse.verse,
  )
  if (!holds) return false
  if (!step || !programShowsItem(useBroadcastStore.getState(), liveItem)) return true
  const index = liveSlidesOf(liveItem).findIndex((s) =>
    s.render?.segments.some((seg) => seg.verseNumber === verse.verse),
  )
  if (index >= 0 && index !== liveSlideIndex) liveGoto(liveItem, index)
  return true
}
