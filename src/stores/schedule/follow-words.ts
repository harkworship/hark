/** Keeps a hymn's or a passage's place when its slides change. */
import { useBroadcastStore, currentPreviewRevision } from "@/stores/broadcast-store"
import type { VerseRenderData, BroadcastTheme } from "@/types/broadcast"
import type { ScheduleItem, ScheduleSlide } from "@/types"
import {
  wordSpan,
  sameSpan,
  sameFit,
  slidesForItem,
  currentFit,
  type WordSpan,
  type SlideFit,
} from "@/lib/schedule-slides"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { onFontsLoaded } from "@/lib/measure-canvas"
import { clamp, itemSlides } from "./slides"
import { useScheduleStore } from "./store"
import { liveFrame, programSourceKey } from "./on-screen"
import { restagePreview } from "./take"

/** The song default theme in a broadcast store state. */
function songThemeIn(s: ReturnType<typeof useBroadcastStore.getState>) {
  return s.themes.find((t) => t.id === s.songThemeId)
}

/** The scripture default theme in a broadcast store state. */
function scriptureThemeIn(s: ReturnType<typeof useBroadcastStore.getState>) {
  return s.themes.find((t) => t.id === s.scriptureThemeId)
}

/** The words of `item` a frame shows, when it shows some of them. */
function spanOf(frame: VerseRenderData | null, item: ScheduleItem): WordSpan | undefined {
  const span = frame ? wordSpan(frame) : undefined
  return span?.item === item.id ? span : undefined
}

/**
 * The slide that shows exactly `span`, or else the first one holding its
 * first words, in either language when a hymn shows two. -1 for none.
 */
function slideShowing(slides: readonly ScheduleSlide[], span: WordSpan): number {
  let holds = -1
  for (let i = 0; i < slides.length; i++) {
    const at = wordSpan(slides[i]!.render)
    if (!at) continue
    if (sameSpan(at, span)) return i
    const first =
      (at.start <= span.start && at.end > span.start) ||
      (at.start2 <= span.start2 && at.end2 > span.start2)
    if (holds < 0 && first) holds = i
  }
  return holds
}

/** Whether `frame` is the title slide `slides` open with. */
function showsTitle(frame: VerseRenderData | null, slides: readonly ScheduleSlide[]): boolean {
  const title = slides[0]?.render.song
  return (
    frame?.song?.kind === "title" &&
    title?.kind === "title" &&
    frame.song.title === title.title &&
    frame.song.number === title.number
  )
}

/**
 * Where a cursor at `index` of `item` goes when its slides change: to the
 * slide that shows the words `frame` shows, or else holds their first word,
 * so Next goes on from the words on screen, never back to the lines before
 * them. A title `frame` goes to the title slide when there is one again.
 * Without a frame of the item, the words the old slides had at the cursor
 * stand in. A cursor with no words to go by keeps its index within the new
 * slides. `cued` names the words, or the title, the operator cued, when
 * Preview shows a slide split again around them.
 */
function followWords(
  item: ScheduleItem,
  index: number,
  frame: VerseRenderData | null,
  old: () => ScheduleSlide[] | null,
  slides: readonly ScheduleSlide[],
  cued?: Cued,
): number {
  const title = cued === "title"
  if (title ? slides[0]?.render.song?.kind === "title" : showsTitle(frame, slides)) return 0
  const was = old()?.[index]
  const span =
    (title ? undefined : cued) ?? spanOf(frame, item) ?? (was ? wordSpan(was.render) : undefined)
  const to = span ? slideShowing(slides, span) : -1
  return to >= 0 ? to : clamp(index, 0, slides.length - 1)
}

/** Whether Preview shows these words: the same reference, lines and slide. */
function previewShows(
  preview: VerseRenderData | null,
  render: VerseRenderData | null | undefined,
): boolean {
  return !!preview && !!render && JSON.stringify(preview) === JSON.stringify(render)
}

/** The words the operator cued, or a hymn's title slide. */
type Cued = WordSpan | "title"

/**
 * What the operator cued, while Preview shows a slide split again around it
 * or put in its place, with the cued item and Preview's counter then. Split
 * back, or with the title slide back, Preview goes back to it, not to the
 * first lines of the slide that held it. A new cue or a new copy of the item
 * lets it go.
 */
let cueAnchor: { rev: number; item: ScheduleItem; cued: Cued } | null = null

/**
 * Keep a live and cued hymn's or passage's place when its slides change. The
 * live and cued cursors move to the slides that hold the words their frames
 * show, so Next airs what follows them. On screen keeps what it shows until
 * the operator moves on, and its key, and Blank's, follow the cursor so the
 * row keeps its red. Preview takes the new split of the slide it showed, so
 * Take airs the words Preview shows. `old` gives an item's slides as they
 * were, or null when they can't be built again, as after a font loads.
 */
function keepPlace(
  kind: "song" | "scripture",
  old: (item: ScheduleItem) => ScheduleSlide[] | null,
) {
  const st = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  const patch: { liveSlideIndex?: number; cuedIndex?: number } = {}
  const keys: { programSource?: string; preBlackSource?: string } = {}
  const live = st.liveItem
  if (live?.kind === kind) {
    const slides = itemSlides(live)
    const from = st.liveSlideIndex
    const to = followWords(live, from, liveFrame(live), () => old(live), slides)
    if (to !== from) {
      patch.liveSlideIndex = to
      const was = programSourceKey(live, from)
      if (bs.programSource === was) keys.programSource = programSourceKey(live, to)
      if (bs.preBlackSource === was) keys.preBlackSource = programSourceKey(live, to)
    }
  }
  const cued = st.cuedItem
  let restage: ScheduleSlide | undefined
  let anchor: Cued | undefined
  if (cued?.kind === kind) {
    const slides = itemSlides(cued)
    let before: ScheduleSlide[] | null | undefined
    const was = () => (before === undefined ? (before = old(cued)) : before)
    const held =
      cueAnchor?.rev === currentPreviewRevision() && cueAnchor.item === cued
        ? cueAnchor.cued
        : undefined
    const to = followWords(cued, st.cuedIndex, bs.preview, was, slides, held)
    if (to !== st.cuedIndex) patch.cuedIndex = to
    anchor = held ?? spanOf(bs.preview, cued)
    const shows = anchor !== undefined || previewShows(bs.preview, was()?.[st.cuedIndex]?.render)
    // A cued title has no words, so it is held by name.
    if (anchor === undefined && shows && bs.preview?.song?.kind === "title") anchor = "title"
    const now = slides[to]
    if (shows && now && !previewShows(bs.preview, now.render)) restage = now
  }
  if (patch.liveSlideIndex !== undefined || patch.cuedIndex !== undefined) {
    useScheduleStore.setState(patch)
  }
  if (keys.programSource !== undefined || keys.preBlackSource !== undefined) {
    useBroadcastStore.setState(keys)
  }
  if (restage && cued) {
    restagePreview(restage, kind)
    const shown = wordSpan(restage.render)
    const there =
      anchor === "title"
        ? restage.render.song?.kind === "title"
        : !anchor || !shown || sameSpan(anchor, shown)
    cueAnchor =
      anchor && !there ? { rev: currentPreviewRevision(), item: cued, cued: anchor } : null
  }
}

/**
 * Call `follow` with the old and new fit when the main screen changes shape,
 * Keep words large is turned on or off, or Word size moves.
 */
function onFitChange(follow: (before: SlideFit, after: SlideFit) => void): () => void {
  type Words = { keepWordsLarge: boolean; wordSize: number }
  const words = (s: Words) => ({ large: s.keepWordsLarge, size: s.wordSize / 100 })
  const screen = () => useOutputStore.getState().monitor?.size
  const check = (before: SlideFit, after: SlideFit) => {
    if (!sameFit(before, after)) follow(before, after)
  }
  const unScreen = useOutputStore.subscribe((s, prev) => {
    const now = words(useSettingsStore.getState())
    check({ screen: prev.monitor?.size, ...now }, { screen: s.monitor?.size, ...now })
  })
  const unLarge = useSettingsStore.subscribe((s, prev) =>
    check({ screen: screen(), ...words(prev) }, { screen: screen(), ...words(s) }),
  )
  return () => {
    unScreen()
    unLarge()
  }
}

/**
 * Follow the live and cued `kind` through everything that splits it again:
 * its theme, such as a save in a designer, the main screen's shape, Keep
 * words large, Word size, and a font that finishes loading.
 */
function startFollow(
  kind: "song" | "scripture",
  themeIn: (s: ReturnType<typeof useBroadcastStore.getState>) => BroadcastTheme | undefined,
): () => void {
  const build = (item: ScheduleItem, theme: BroadcastTheme | undefined, fit: SlideFit) =>
    kind === "song"
      ? slidesForItem(item, undefined, theme, fit)
      : slidesForItem(item, theme, undefined, fit)
  const unTheme = useBroadcastStore.subscribe((s, prev) => {
    if (s.themes === prev.themes) {
      const id = kind === "song" ? "songThemeId" : "scriptureThemeId"
      if (s[id] === prev[id]) return
    }
    const before = themeIn(prev)
    if (before === themeIn(s)) return
    keepPlace(kind, (item) => build(item, before, currentFit()))
  })
  const unFit = onFitChange((before) => {
    const theme = themeIn(useBroadcastStore.getState())
    keepPlace(kind, (item) => build(item, theme, before))
  })
  const unFonts = onFontsLoaded(() => keepPlace(kind, () => null))
  return () => {
    unTheme()
    unFit()
    unFonts()
  }
}

/** Keep a live or cued hymn's place when its slides change. See {@link keepPlace}. */
export function startSongFollow(): () => void {
  return startFollow("song", songThemeIn)
}

/** Keep a live or cued passage's place when its pages change. See {@link keepPlace}. */
export function startPassageFollow(): () => void {
  return startFollow("scripture", scriptureThemeIn)
}
