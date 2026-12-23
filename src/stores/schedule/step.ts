/** Where Next and Back go, from the words the room last saw. */
import type { VerseRenderData } from "@/types/broadcast"
import { frameRunsOver } from "@/lib/measure-canvas"
import { themeForScreen, mainScreen, wordSpan, sameSpan } from "@/lib/schedule-slides"
import type { ScheduleSlide } from "@/types"
import { songTheme, scriptureTheme } from "./slides"
import { useScheduleStore } from "./store"
import { liveFrame } from "./on-screen"
import { gapTarget } from "./gap"

/**
 * Whether `frame` runs off the bottom of the main screen as it draws now, even
 * at the smallest size its words shrink to. A frame split for a smaller theme,
 * a lower Word size or a wider screen can, after a change while it was up.
 */
export function runsOffScreen(frame: VerseRenderData | null): boolean {
  if (!frame) return false
  const theme = frame.song ? songTheme() : scriptureTheme()
  return !!theme && frameRunsOver(themeForScreen(theme, mainScreen()), frame)
}

/**
 * The slide to step to when the passage or hymn on air has been split
 * differently since it went up, by a theme, the main screen's shape, Word
 * size or a font that loaded late, so its index no longer names what the room
 * sees. Step to the slide that holds the first unread words in that
 * direction. Null when the slide at the index still shows those words.
 * `cut` says whether the frame runs off the screen as it draws now, so the
 * room saw only its top.
 */
export function repaginatedTarget(
  frame: VerseRenderData | null,
  slides: readonly ScheduleSlide[],
  index: number,
  delta: number,
  cut: () => boolean = () => false,
): number | null {
  const shown = frame && wordSpan(frame)
  const first = slides.findIndex(({ render }) => wordSpan(render))
  if (!shown || first < 0 || wordSpan(slides[first]!.render)?.item !== shown.item) return null
  const at = slides[index] && wordSpan(slides[index].render)
  if (at && sameSpan(at, shown)) return null
  if (delta > 0) {
    // The first slide with words the room hasn't seen, in either language.
    // A frame cut off at the bottom showed the room only its top, and no one
    // knows how much, so Next airs it again from the slide holding its first
    // words. That may repeat a line but never skips one.
    const top = cut()
    const next = slides.findIndex(({ render }) => {
      const span = wordSpan(render)
      if (!span) return false
      return top
        ? span.end > shown.start || span.end2 > shown.start2
        : span.end > shown.end || span.end2 > shown.end2
    })
    return next >= 0 ? next : slides.length
  }
  for (let i = slides.length - 1; i >= 0; i--) {
    const span = wordSpan(slides[i]!.render)
    if (span && (span.start < shown.start || span.start2 < shown.start2)) return i
  }
  // Back from the first words: a hymn's title slide, or past the start.
  return first - 1
}

/**
 * Where a step of `delta` goes in the live item's slides, as Next and
 * Previous work it out: a deck's click builds aside, from the words On screen
 * shows, or Blank holds, when the item has been split again since they went
 * up. It may land past either end, where the item has no more slides.
 */
export function liveStepTarget(slides: readonly ScheduleSlide[], delta: number): number {
  const s = useScheduleStore.getState()
  if (!s.liveItem) return -1
  const frame = liveFrame(s.liveItem)
  // A title slide left on screen after the theme dropped it steps on to the
  // first words, or nowhere back.
  if (frame?.song?.kind === "title" && slides[0]?.render.song?.kind !== "title") {
    return delta > 0 ? 0 : -1
  }
  return (
    gapTarget(s.liveItem, s.liveGap, slides, delta) ??
    repaginatedTarget(frame, slides, s.liveSlideIndex, delta, () => runsOffScreen(frame)) ??
    s.liveSlideIndex + delta
  )
}
