/** What Preview and the room show, compared with an item's slides. */
import type { ScheduleItem, ScheduleSlide, MediaItem, Slide } from "@/types"
import type { VerseRenderData, VerseSegment } from "@/types/broadcast"
import { useBroadcastStore, isCleared, isHeld, STEP_OFF_AIR } from "@/stores/broadcast-store"
import { wordSpan, sameSpan } from "@/lib/schedule-slides"
import { formatBinding, resolveBindings } from "@/lib/hotkeys"
import { useSettingsStore } from "@/stores/settings-store"
import { notify } from "@/engine/notify"
import { useScheduleStore } from "./store"

/**
 * The live item's frame: On screen's, or the one Blank holds to bring back.
 * Null when neither shows the live item.
 */
export function liveFrame(item: ScheduleItem): VerseRenderData | null {
  const bs = useBroadcastStore.getState()
  if (programShowsItem(bs, item)) return bs.program
  return bs.preBlackSource?.startsWith(`${item.id}|`) ? bs.preBlackProgram : null
}

const revisions = new WeakMap<ScheduleItem, string>()

/**
 * The content an item publishes, as a string. Items are replaced, never
 * mutated, so it is cached per object. Ids stay the same when the content
 * changes: detection refines a chapter-only verse in place, an ephemeral song
 * id ignores the language mode, and a sermon summary swaps its slides.
 */
function contentRevision(item: ScheduleItem): string {
  let rev = revisions.get(item)
  if (rev !== undefined) return rev
  switch (item.kind) {
    case "scripture":
      rev = `${item.reference}|${item.verses.map((v) => `${v.book_number}.${v.chapter}.${v.verse}`).join(",")}`
      break
    case "song":
      rev = `${item.displayMode ?? "primary"}|${item.pairedLabel ?? ""}`
      break
    case "media":
      rev = item.media.id
      break
    case "presentation":
      rev = `${item.title}|${item.slides.map((s) => s.id).join(",")}`
      break
  }
  revisions.set(item, rev)
  return rev
}

/** The key Program keeps for the item, its content and the slide it shows. */
export function programSourceKey(item: ScheduleItem, index: number): string {
  return `${item.id}|${contentRevision(item)}|${index}`
}

type ProgramState = ReturnType<typeof useBroadcastStore.getState>

/** Whether the room is seeing this item, regardless of where its cursor moved. */
export function programShowsItem(s: ProgramState, item: ScheduleItem | null): boolean {
  return !!item && !s.programCountdown && !!s.programSource?.startsWith(`${item.id}|`)
}

/** Whether Preview holds anything to take. An empty Preview never airs black. */
export function hasPreview(s: ProgramState): boolean {
  return s.preview !== null || s.previewMedia !== null || s.previewSlide !== null
}

/**
 * Whether Program is showing this exact item, content and slide right now.
 * Black, Clear and a countdown keep the live item as the strip's cursor but
 * take it off air, so the red on-air markers follow this and not `liveItem`
 * alone. `gapSlideId` is the on-air slide while a gap is open: the deck no
 * longer shows it, so no index of the item matches, but it is still on air.
 */
export function programShows(
  s: ProgramState,
  item: ScheduleItem | null,
  slideIndex: number,
  gapSlideId: string | null = null,
): boolean {
  if (!item || s.programCountdown || s.programSource === null) return false
  if (s.programSource === programSourceKey(item, slideIndex)) return true
  return (
    gapSlideId !== null &&
    item.kind === "presentation" &&
    s.programSlide?.id === gapSlideId &&
    s.programSource.startsWith(`${item.id}|`)
  )
}

const sameSegments = (a: VerseSegment[] | undefined, b: VerseSegment[] | undefined) =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a ?? []).every((x, i) => x.verseNumber === b![i]!.verseNumber && x.text === b![i]!.text)

/**
 * Whether Program's frame holds this slide's words, slide render and media. A
 * theme change can repaginate a passage after Take, so the same index can name
 * a different page than the one on air.
 */
export function programHasSlide(s: ProgramState, slide: ScheduleSlide | undefined): boolean {
  return frameHasSlide(s.program, s.programMedia, s.programSlide, slide)
}

/** Whether Preview's frame holds this slide. Clear preview empties the frame. */
export function previewHasSlide(s: ProgramState, slide: ScheduleSlide | undefined): boolean {
  return frameHasSlide(s.preview, s.previewMedia, s.previewSlide, slide)
}

function frameHasSlide(
  verse: VerseRenderData | null,
  media: MediaItem | null,
  frameSlide: Slide | null,
  slide: ScheduleSlide | undefined,
): boolean {
  if (!slide || !verse) return false
  const shown = wordSpan(verse)
  const candidate = wordSpan(slide.render)
  return (
    (!shown || !candidate || sameSpan(shown, candidate)) &&
    verse.song?.kind === slide.render.song?.kind &&
    verse.song?.label === slide.render.song?.label &&
    (frameSlide?.id ?? null) === (slide.slide?.id ?? null) &&
    // A PowerPoint re-render keeps slide ids and bumps the image URL's version.
    (frameSlide?.background.image?.src ?? null) === (slide.slide?.background.image?.src ?? null) &&
    (media?.id ?? null) === (slide.media?.id ?? null) &&
    sameSegments(verse.segments, slide.render.segments) &&
    sameSegments(verse.secondary?.segments, slide.render.secondary?.segments)
  )
}

/** Whether Preview holds anything, as a hook. */
export function usePreviewHolds(): boolean {
  return useBroadcastStore(hasPreview)
}

/** True while the live item's live slide is on the output. */
export function useLiveOnAir(): boolean {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  return useBroadcastStore((s) => programShows(s, liveItem, liveSlideIndex, gapSlideId))
}

/**
 * Whether Next steps the live item: a part of it is on screen, or Blank holds
 * one to bring back. Under a countdown, or once it is cleared, Next leaves the
 * screen alone.
 */
export function liveSteps(): boolean {
  const { liveItem } = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  if (programShowsItem(bs, liveItem)) return true
  return !!liveItem && !!bs.preBlackSource?.startsWith(`${liveItem.id}|`)
}

/**
 * Whether a part of the live item is on screen, so stepping it only changes
 * which part the room sees. Blank, Remove and a countdown keep the live item as
 * the cursor but take it off air, and a step then would open the screen. Under
 * Clear a step would change words nobody sees. So it does nothing and says why.
 */
export function liveOnAir(): boolean {
  const { liveItem } = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  if (isCleared(bs)) {
    const key = formatBinding(resolveBindings(useSettingsStore.getState().hotkeys).clear)
    notify.info("The words are still cleared", {
      id: STEP_OFF_AIR,
      detail: `The arrows wait until you bring them back${key && ` with ${key}`}.`,
      action: {
        label: "Bring back",
        primary: true,
        run: () => {
          const now = useBroadcastStore.getState()
          if (isCleared(now)) now.toggleClear()
        },
      },
      requeue: false,
    })
    return false
  }
  if (!liveItem) return false
  // Any part of the item counts: a theme change can move the live index
  // while the page put up before it stays on screen.
  if (programShowsItem(bs, liveItem)) return true
  if (bs.logoUp) {
    const key = formatBinding(resolveBindings(useSettingsStore.getState().hotkeys).logo)
    notify.info("Your logo is still up", {
      id: STEP_OFF_AIR,
      detail: `The arrows wait until you take it down${key && ` with ${key}`}.`,
      action: {
        label: "Bring back",
        primary: true,
        run: () => useBroadcastStore.getState().hideLogo(),
      },
      requeue: false,
    })
    return false
  }
  if (isHeld(bs)) {
    const key = formatBinding(resolveBindings(useSettingsStore.getState().hotkeys).blank)
    notify.info("The screen is blank", {
      id: STEP_OFF_AIR,
      detail: `Press ${key} to bring it back, then step.`,
    })
  } else
    notify.info("Nothing from the last item is on screen", {
      id: STEP_OFF_AIR,
      detail: "Show a part to put it back on screen.",
    })
  return false
}
