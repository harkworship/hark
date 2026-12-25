/** What the keys, the buttons and the remote do with the schedule. */
import type { Verse, ScheduleSource, Song, MediaItem, Presentation } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { notify } from "@/engine/notify"
import { cueItem, liveGoto, liveSlidesOf, neighborWithSlides } from "./cue"
import {
  verseItem,
  passageItem,
  songItem,
  mediaItem,
  presentationItem,
  rowOf,
  cameFrom,
} from "./items"
import type { CueSongOpts } from "./state"
import { useScheduleStore } from "./store"
import { liveOnAir, previewHasSlide } from "./on-screen"
import { itemSlides, clamp } from "./slides"
import { singleVerse, sameWords, waiting, chapterVerseItem, stepInChapter } from "./chapter"
import { clearCue, justMovedOn, takePreview } from "./take"
import { liveStepTarget } from "./step"

export const scheduleActions = {
  /** Cue a Bible verse into Preview. `source` says where it came from, such as the heard card. */
  cueVerse: (verse: Verse, reference: string, source?: ScheduleSource) => {
    cueItem(verseItem(verse, reference, source), 0)
  },
  /** Cue a multi-verse passage into Preview (slide 0 of its reflow). */
  cuePassage: (verses: Verse[], reference: string, source?: ScheduleSource) => {
    cueItem(passageItem(verses, reference, source), 0)
  },
  /**
   * Cue a song's stanza into Preview. `opts` carries the bilingual display mode
   * and sibling, so the cued snapshot drives Preview and, on Take, Program
   * through `slidesForItem`. Preview needs no separate override.
   */
  cueSong: (song: Song, index: number, opts?: CueSongOpts) => {
    cueItem(songItem(song, opts), index)
  },
  /** Cue an image/video into Preview. */
  cueMedia: (media: MediaItem) => {
    cueItem(mediaItem(media), 0)
  },
  /** Cue a presentation's slide into Preview. */
  cuePresentation: (presentation: Presentation, index: number) => {
    cueItem(presentationItem(presentation), index)
  },

  /**
   * Put a verse on screen now, leaving Preview as it is. The heard card's
   * Show and hands-off mode use it, so what the operator cued stays cued.
   */
  showVerse: (verse: Verse, reference: string) => {
    liveGoto(verseItem(verse, reference), 0)
  },
  /** Put a passage on screen from its first slide now, leaving Preview as it is. */
  showPassage: (verses: Verse[], reference: string) => {
    liveGoto(passageItem(verses, reference), 0)
  },
  /** Put a song's stanza on screen now, leaving Preview as it is. */
  showSong: (song: Song, index: number, opts?: CueSongOpts) => {
    liveGoto(songItem(song, opts), index)
  },

  /**
   * Single-click a schedule item to cue it into Preview, at its first slide or
   * at `index`. False when Preview got nothing, such as a deck with every
   * slide hidden.
   */
  selectItem: (id: string, index = 0): boolean => {
    const s = useScheduleStore.getState()
    const item = s.items.find((i) => i.id === id)
    if (!item) return false
    s.setActiveItem(id)
    return cueItem(item, index)
  },
  /** Double-click a schedule item to cue it and take it live. */
  takeItem: (id: string) => {
    scheduleActions.selectItem(id)
    scheduleActions.commitLive()
  },

  /** Move the live program to a slide of the live item. */
  selectSlide: (index: number) => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem && liveOnAir()) liveGoto(liveItem, index)
  },
  nextSlide: () => scheduleActions.liveAdvance(1),
  prevSlide: () => scheduleActions.liveAdvance(-1),

  /** A click on a part of the item in Preview: cue that part. Nothing airs. */
  previewSlide: (index: number) => {
    const { cuedItem } = useScheduleStore.getState()
    if (cuedItem) cueItem(cuedItem, index)
  },
  /** Double-click or Enter on a part of the item in Preview: cue it, then Take. */
  showSlide: (index: number) => {
    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    // Cueing the part Preview already holds would count as a new cue and let
    // a quick second Enter air the row a Take just moved on to, unseen.
    const held =
      cuedItem &&
      cuedIndex === index &&
      previewHasSlide(useBroadcastStore.getState(), itemSlides(cuedItem)[index])
    if (!held) scheduleActions.previewSlide(index)
    scheduleActions.commitLive()
  },
  /**
   * A click on a verse of the cued verse's chapter: cue that verse instead.
   * The same verse with other words, such as a heard verse that came in
   * partial, is cued again with the chapter's words.
   */
  previewChapterVerse: (verse: Verse) => {
    const { cuedItem } = useScheduleStore.getState()
    const cued = singleVerse(cuedItem)
    if (!cuedItem || !cued || sameWords(cued, verse)) return
    waiting.cued = null
    cueItem(chapterVerseItem(cuedItem, verse), 0)
  },
  /**
   * Double-click or Enter on a verse of the cued verse's chapter: cue it,
   * then Take, so the words of the row pressed are what airs.
   */
  showChapterVerse: (verse: Verse) => {
    scheduleActions.previewChapterVerse(verse)
    if (sameWords(singleVerse(useScheduleStore.getState().cuedItem), verse)) {
      scheduleActions.commitLive()
    }
  },
  /** A click on a verse of the live verse's chapter: put it on screen. */
  liveChapterVerse: (verse: Verse) => {
    const { liveItem } = useScheduleStore.getState()
    const live = singleVerse(liveItem)
    if (!liveItem || !live || sameWords(live, verse) || !liveOnAir()) return
    waiting.live = null
    liveGoto(chapterVerseItem(liveItem, verse), 0)
  },
  /**
   * Step Preview through the cued item, or through the chapter of a cued
   * verse. It stops at the ends, and with nothing cued it does nothing.
   * Nothing airs.
   */
  previewAdvance: (delta: number) => {
    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    if (!cuedItem) return
    if (singleVerse(cuedItem)) {
      stepInChapter("cued", cuedItem, cuedIndex, delta)
      return
    }
    const target = cuedIndex + delta
    if (target >= 0 && target < itemSlides(cuedItem).length) cueItem(cuedItem, target)
  },
  /** Home and End. A picture or clip has one part, so it plays on. */
  firstSlide: () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    if (!liveItem || liveItem.kind === "media" || !liveOnAir()) return
    if (singleVerse(liveItem)) stepInChapter("live", liveItem, liveSlideIndex, "first")
    else liveGoto(liveItem, 0)
  },
  lastSlide: () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    if (!liveItem || liveItem.kind === "media" || !liveOnAir()) return
    if (singleVerse(liveItem)) stepInChapter("live", liveItem, liveSlideIndex, "last")
    else liveGoto(liveItem, liveSlidesOf(liveItem).length - 1)
  },

  nextItem: () => {
    const s = useScheduleStore.getState()
    if (s.items.length === 0) return
    const cur = s.items.findIndex((i) => i.id === s.activeItemId)
    // A heard verse, or anything else from outside the schedule, can take the
    // row's place in Preview and be shown from there. The row still waits.
    const last = s.cuedItem ?? s.liveItem
    const waits = last && rowOf(s.items, last) < 0 && cur >= 0 && rowOf(s.items, s.liveItem) !== cur
    const next = s.items[waits ? cur : clamp(cur + 1, 0, s.items.length - 1)]
    if (next) scheduleActions.selectItem(next.id)
  },
  prevItem: () => {
    const s = useScheduleStore.getState()
    if (s.items.length === 0) return
    const cur = s.items.findIndex((i) => i.id === s.activeItemId)
    const prev = s.items[clamp(cur - 1, 0, s.items.length - 1)]
    if (prev) scheduleActions.selectItem(prev.id)
  },

  clearCue,

  /**
   * Send the cued item to the live program. It becomes the live item, and
   * Preview moves on to the next schedule item or empties. With Preview
   * empty this does nothing, so Take never airs what the operator cleared.
   * False when nothing went up.
   */
  commitLive: (): boolean => {
    if (!justMovedOn()) return takePreview()
    notify.info("Preview just moved on", {
      id: "take-settle",
      detail: "Check the next item in Preview, then Show it.",
    })
    return false
  },

  /**
   * Step the live program without touching Preview. A slide's click builds
   * go first. Then it steps through the live item, or through the chapter of
   * a live verse, and stops at the ends. Going back lands on a slide as the
   * room last saw it, with every build showing.
   */
  liveAdvance: (delta: number) => {
    // This sits before the liveItem check so it works for ephemeral takes too.
    if (useBroadcastStore.getState().stepProgramBuild(delta > 0 ? 1 : -1)) return
    const s = useScheduleStore.getState()
    if (!s.liveItem || !liveOnAir()) return
    if (singleVerse(s.liveItem)) {
      stepInChapter("live", s.liveItem, s.liveSlideIndex, delta)
      return
    }
    const slides = liveSlidesOf(s.liveItem)
    const target = liveStepTarget(slides, delta)
    if (target >= 0 && target < slides.length) liveGoto(s.liveItem, target, delta < 0)
  },

  /**
   * Show the schedule item after the live one, when Preview holds it. A video
   * set to go on to the next item when it ends uses this.
   */
  liveNextItem: () => {
    const s = useScheduleStore.getState()
    if (!liveOnAir()) return
    const at = rowOf(s.items, s.liveItem)
    const next = at >= 0 ? neighborWithSlides(s.items, at, 1) : null
    // The next row goes on as Preview has it, as a Take would, with any trim
    // or change made there, and Preview moves on. When the operator cleared
    // Preview or cued something else, the last frame stays up instead, since
    // nothing they staged is the next row.
    if (
      next &&
      s.cuedItem &&
      cameFrom(s.cuedItem, next.item.id) &&
      previewHasSlide(useBroadcastStore.getState(), itemSlides(s.cuedItem)[s.cuedIndex])
    ) {
      takePreview()
      return
    }
    notify.info("The video ended", {
      id: "video-next",
      detail: next
        ? "The next item isn't in Preview, so the last frame stays up. Cue it and press Enter."
        : at < 0 && s.items.length > 0
          ? "It isn't in the schedule, so nothing comes after it. The last frame stays up until you Show something else."
          : "There's no next item in the schedule. The last frame stays up until you Show something else.",
    })
  },
}
