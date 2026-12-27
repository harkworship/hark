/** What each half of the Slides piece holds. */
import type { ScheduleItem, ScheduleSlide, Verse } from "@/types"
import { useBroadcastStore, isHeld, isOnAir } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSlideFit } from "@/hooks/use-slide-fit"
import { useMemo, useSyncExternalStore, useEffect } from "react"
import { slidesForItem } from "@/lib/schedule-slides"
import {
  singleVerse,
  chapterOf,
  useScheduleStore,
  usePreviewHolds,
  previewHasSlide,
  programHasSlide,
} from "@/stores"
import { onChapterLoaded, chapterFailed, fetchChapter } from "@/lib/chapters"
import { programShowsItem } from "@/stores/schedule-store"
import { totalClickSteps } from "@/lib/element-builds"
import type { SideView } from "./side"
import { partsOf, chapterAt, chapterPage, placeOf, titleOf, nameOf, kindWord } from "./parts"
import { useBindingLabel } from "./side"

const MEDIA_PLACE = { image: "Image", video: "Video", sound: "" }

const EMPTY: Omit<SideView, "status" | "blank"> = {
  kind: "none",
  item: null,
  parts: [],
  at: -1,
  title: "",
  place: "",
  heard: false,
  builds: null,
  ending: null,
}

/** A passage or song split by its theme, the main screen and Keep words large, as the screen splits it. */
function useSlidesOf(item: ScheduleItem | null): ScheduleSlide[] {
  const scriptureTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.scriptureThemeId))
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))
  const fit = useSlideFit()
  return useMemo(
    () => (item ? slidesForItem(item, scriptureTheme, songTheme, fit) : []),
    [item, scriptureTheme, songTheme, fit],
  )
}

/**
 * The chapter of `item`'s one verse, asked for when it is not in yet. Until it
 * comes, and for anything else, this is null. `missing` says so when it could
 * not be read, since one verse alone looks like all there is.
 */
function useChapter(item: ScheduleItem | null): {
  chapter: Verse[] | null
  missing: string | null
} {
  const verse = singleVerse(item)
  const chapter = useSyncExternalStore(onChapterLoaded, () =>
    verse ? chapterOf(verse) : undefined,
  )
  const failed = useSyncExternalStore(
    onChapterLoaded,
    () => !!verse && chapterFailed(verse.translation_id, verse.book_number, verse.chapter),
  )
  useEffect(() => {
    if (verse && !chapter) {
      // `failed` says when this went wrong.
      fetchChapter(verse.translation_id, verse.book_number, verse.chapter).catch(() => {})
    }
  }, [verse, chapter])
  return {
    chapter: verse && chapter?.some((v) => v.verse === verse.verse) ? chapter : null,
    missing:
      verse && !chapter && failed
        ? `Couldn't load the rest of ${verse.book_name} ${verse.chapter}. Step on to try again.`
        : null,
  }
}

export function usePreviewSide(): SideView {
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  const cuedIndex = useScheduleStore((s) => s.cuedIndex)
  const inSchedule = useScheduleStore((s) => s.items.some((i) => i.id === s.cuedItem?.id))
  const holds = usePreviewHolds()
  const mediaHeld = useBroadcastStore((s) => s.previewMedia !== null)
  const item = holds ? cuedItem : null
  const slides = useSlidesOf(item)
  const { chapter, missing } = useChapter(item)
  // Preview's frame can lag a theme change for a moment. The part is only
  // outlined while Preview holds its words, so the outline never names a
  // part Take would not air.
  const holdsPart = useBroadcastStore((s) => previewHasSlide(s, slides[cuedIndex]))
  const parts = useMemo(() => partsOf(chapter, slides, "preview"), [chapter, slides])

  return useMemo(() => {
    if (!item) return { ...EMPTY, status: "", blank: null }
    // A heard verse or song that waits in Preview, from the heard card. Only
    // that card cues with a source other than manual, and it never adds to
    // the schedule.
    const heard = item.source !== "manual" && !inSchedule
    if (item.kind === "media") {
      return {
        ...EMPTY,
        kind: mediaHeld ? "media" : "none",
        item,
        title: item.media.name,
        place: MEDIA_PLACE[item.media.kind],
        status: "",
        blank: null,
      }
    }
    const at = chapter
      ? chapterAt(chapter, singleVerse(item)!, holdsPart)
      : holdsPart
        ? cuedIndex
        : -1
    const page = chapter && at >= 0 ? chapterPage(slides, cuedIndex) : undefined
    const place = placeOf(item, slides, at, chapter, page?.pageLabel)
    return {
      ...EMPTY,
      kind: "list",
      item,
      parts,
      at,
      title: titleOf(item, chapter),
      place: heard ? (page ? `Heard just now · ${place}` : "Heard just now") : place,
      ...page,
      heard,
      ending: missing,
      status: "",
      blank: null,
    }
  }, [item, cuedIndex, slides, parts, chapter, missing, inSchedule, mediaHeld, holdsPart])
}

/** The name of what Enter would show, for the line at the end of an item. */
function useNextName(): string | null {
  const holds = usePreviewHolds()
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  return holds && cuedItem ? nameOf(cuedItem) : null
}

/** While the screen is blank, what brings back what: "B brings John 3:16 back." Null when it isn't. */
export function useBlankNote(): string | null {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const held = useBroadcastStore((s) => isHeld(s) && !isOnAir(s))
  const name = useBroadcastStore((s) => {
    if (s.preBlackCountdown) return "the countdown"
    if (liveItem && s.preBlackSource?.startsWith(`${liveItem.id}|`)) return nameOf(liveItem)
    return s.preBlackMedia?.name ?? s.preBlackProgram?.reference ?? null
  })
  const key = useBindingLabel("blank")
  return held ? `${key} brings ${name ?? "it"} back.` : null
}

export function useScreenSide(): SideView {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const onAir = useBroadcastStore((s) => programShowsItem(s, liveItem))
  const programSlideId = useBroadcastStore((s) => s.programSlide?.id)
  const blank = useBlankNote()
  const countdown = useBroadcastStore((s) => s.programCountdown !== null)
  const anything = useBroadcastStore(isOnAir)
  const mediaOnAir = useBroadcastStore((s) => s.programMedia !== null)
  const buildStep = useBroadcastStore((s) => s.programBuildStep)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const totalBuilds = useMemo(() => totalClickSteps(programSlide), [programSlide])
  const slides = useSlidesOf(liveItem)
  const { chapter, missing } = useChapter(liveItem)
  const next = useNextName()
  // Enter only says that the sound background is off, while it is.
  const soundOff = useSettingsStore((s) => !s.soundBackground)
  const cuedOff = useBroadcastStore((s) => s.previewMedia?.kind === "sound") && soundOff
  // A theme change can repaginate the passage after Take. The live part is
  // only red while Program's frame holds its words.
  const pageIndex = useBroadcastStore((s) => {
    if (!onAir || liveItem?.kind === "presentation") return -1
    if (programHasSlide(s, slides[liveSlideIndex])) return liveSlideIndex
    return liveItem?.kind === "scripture"
      ? slides.findIndex((slide) => programHasSlide(s, slide))
      : -1
  })
  const parts = useMemo(() => partsOf(chapter, slides, "screen"), [chapter, slides])
  const deckIndex = useMemo(
    () =>
      programSlideId === undefined
        ? -1
        : slides.findIndex((slide) => slide.slide?.id === programSlideId),
    [programSlideId, slides],
  )

  return useMemo(() => {
    if (blank) return { ...EMPTY, status: `Screen is blank. ${blank}`, blank }
    const none = (status: string, busy = false): SideView => ({
      ...EMPTY,
      status,
      blank: null,
      busy,
    })
    if (!liveItem || !onAir) {
      if (countdown) return none("The countdown is on screen.", true)
      if (anything) return none("Something outside the schedule is on screen.", true)
      const state = liveItem ? "Screen is clear." : "Nothing on screen."
      return none(cuedOff ? state : `${state} Enter shows this.`)
    }
    if (liveItem.kind === "media") {
      return {
        ...EMPTY,
        kind: mediaOnAir ? "media" : "none",
        item: liveItem,
        title: liveItem.media.name,
        place: MEDIA_PLACE[liveItem.media.kind],
        status: "",
        blank: null,
      }
    }
    const at = chapter
      ? chapterAt(chapter, singleVerse(liveItem)!, pageIndex >= 0)
      : liveItem.kind === "presentation"
        ? deckIndex
        : pageIndex
    const page = chapter && at >= 0 ? chapterPage(slides, pageIndex) : undefined
    // A verse split over pages ends the chapter only on its last page.
    const lastPage = !chapter || pageIndex === slides.length - 1
    const last = at >= 0 && at === parts.length - 1 && lastPage
    const kind = kindWord(liveItem, chapter)
    return {
      ...EMPTY,
      kind: "list",
      item: liveItem,
      parts,
      at,
      title: titleOf(liveItem, chapter),
      place: placeOf(liveItem, slides, at, chapter, page?.pageLabel),
      ...page,
      builds: totalBuilds > 0 && at >= 0 ? `Build ${buildStep} of ${totalBuilds}` : null,
      ending:
        missing ?? (last ? `End of the ${kind}.${next ? ` Enter shows ${next}.` : ""}` : null),
      status: "",
      blank: null,
    }
  }, [
    blank,
    liveItem,
    onAir,
    countdown,
    anything,
    mediaOnAir,
    chapter,
    missing,
    slides,
    parts,
    deckIndex,
    pageIndex,
    totalBuilds,
    buildStep,
    next,
    cuedOff,
  ])
}
