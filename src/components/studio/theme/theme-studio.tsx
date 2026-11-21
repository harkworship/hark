/**
 * The Studio theme designer for Scripture and Song themes: the top bar, the
 * library rail and drawer, the stage with a real sample verse or hymn slide
 * and its toolbar, the side panels, the hint row and the readability line.
 * The Song designer adds a page strip of the hymn's slides.
 */
import { useCallback, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Dialog as DialogPrimitive } from "radix-ui"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  LayersIcon,
  LayoutGridIcon,
  ListIcon,
  MinusIcon,
  PaletteIcon,
  PlayIcon,
  PlusIcon,
  ScanIcon,
  SparklesIcon,
  TypeIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useBroadcastStore, useSongStore } from "@/stores"
import { songOf } from "@/search/data"
import { isChorusSlide, slideDeps } from "@/lib/song-style"
import { songSlideRules } from "@/lib/song-slides"
import { cn } from "@/lib/utils"
import type { SongSummary } from "@/types"
import { hydrateBrandKit } from "@/stores/brand-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { Chip, HintRow, StudioMenu, StudioRail, StudioTopBar, Tip, type RailTab } from "../shell"
import { stepZoom } from "../slides/studio-ui"
import { ThemeStage } from "./stage"
import { ThemeToolbar } from "./toolbars"
import { ThemeSidePanel } from "./panels"
import { ThemeDrawer } from "./drawers"
import { SAMPLES } from "./samples"
import { LiveThumb } from "./thumb"
import { trimCanvasImages } from "./photo-caches"
import {
  chorusOnShow,
  themeUi,
  useThemeUi,
  type ThemeMode,
  type ThemePanel,
  type ThemeTab,
} from "./studio-ui"
import { HymnPicker } from "./hymn-picker"
import {
  askToLeave,
  cancelMeasure,
  darkenPhoto,
  deleteTheme,
  hasPicture,
  isDirty,
  leaveLook,
  onStage,
  playTransition,
  rebuildHymn,
  redo,
  save,
  scheduleMeasure,
  edit,
  showHymn,
  showSlide,
  stepSlide,
  stopPlay,
  trimReadCache,
  undo,
  unhoverLook,
} from "./actions"

const bs = () => useBroadcastStore.getState()

const SCRIPTURE_TABS: RailTab<ThemeTab>[] = [
  { id: "looks", label: "Looks", icon: SparklesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: PaletteIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

const SONG_TABS: RailTab<ThemeTab>[] = [
  { id: "looks", label: "Looks", icon: SparklesIcon },
  { id: "layouts", label: "Layouts", icon: LayoutGridIcon },
  { id: "sections", label: "Sections", icon: ListIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: PaletteIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

function isTextField(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  )
}

/**
 * The hymn the Song designer shows: the song open in the Songs panel, else
 * the first song of the chosen hymnal. When no hymnal can be read the
 * built-in sample stays. `live` turns false once the studio closes.
 */
async function loadHymn(live: () => boolean): Promise<void> {
  const songs = useSongStore.getState()
  if (songs.selectedSong?.sections.length) {
    showHymn(songs.selectedSong)
    return
  }
  try {
    const rows = await invoke<SongSummary[] | undefined>("list_songs", {
      hymnal: songs.selectedHymnal,
      limit: 1,
    })
    const first = rows?.[0]
    if (!first || !live()) return
    const song = await songOf(first.hymnalSlug, first.id)
    if (song?.sections.length && live()) showHymn(song)
  } catch {
    // No hymnal to read: the sample hymn stays, and the stage says it is a sample.
  }
}

/**
 * Start a session and keep the readability line current while the studio is
 * open. It measures after the draft, the look on trial or the sample changes.
 */
function startStudio(mode: ThemeMode): () => void {
  let live = true
  themeUi.reset(bs().draftTheme, mode)
  if (mode === "song") void loadHymn(() => live)
  void hydrateBrandKit()
  scheduleMeasure(0)
  const unDraft = useBroadcastStore.subscribe((s, prev) => {
    if (s.draftTheme && s.draftTheme !== prev.draftTheme) scheduleMeasure()
    // A title slide or a line limit changes the hymn's slides.
    if (mode === "song" && s.draftTheme !== prev.draftTheme) {
      const a = songSlideRules(s.draftTheme)
      const b = songSlideRules(prev.draftTheme)
      if (a.titleSlide !== b.titleSlide || a.linesPerSlide !== b.linesPerSlide) rebuildHymn()
    }
    // Moving the photo ends when the photo goes.
    if (themeUi.get().movePhoto && !hasPicture(s.draftTheme)) themeUi.set({ movePhoto: false })
  })
  const unUi = useThemeUi.subscribe((s, prev) => {
    if (s.trial !== prev.trial || s.samples !== prev.samples) scheduleMeasure(0)
    // Moving the photo ends when something else is picked or a look goes on trial.
    if (s.movePhoto && (s.sel !== "background" || s.trial)) themeUi.set({ movePhoto: false })
    // A tile that unmounts under the pointer sends no leave, so closing the
    // Looks or Layouts drawer ends its hover.
    const tiles = s.tab === "looks" || s.tab === "layouts"
    if (s.hover && (!tiles || !s.drawerOpen || s.panel)) unhoverLook()
  })
  return () => {
    live = false
    unDraft()
    unUi()
    cancelMeasure()
    unhoverLook()
    stopPlay()
  }
}

/**
 * Esc backs out one step at a time: a Play run, moving the photo, a hovered
 * look, the look on trial, the before and after split, the side panel, then
 * the pick. It never closes the studio. Returns false when there was nothing
 * left to back out of.
 */
function backOut(): boolean {
  const ui = themeUi.get()
  if (ui.confirm || ui.deleting) themeUi.set({ confirm: null, afterLeave: null, deleting: null })
  else if (ui.play) stopPlay()
  else if (ui.movePhoto) themeUi.set({ movePhoto: false })
  else if (ui.hover) unhoverLook()
  else if (ui.trial) leaveLook()
  else if (ui.compare) themeUi.set({ compare: false })
  else if (ui.panel) themeUi.set({ panel: null })
  else if (ui.sel) themeUi.set({ sel: null })
  else return false
  return true
}

function onStudioKey(e: ReactKeyboardEvent<HTMLDivElement>) {
  // Menus and popovers sit outside the studio in the page; their keys are theirs.
  if (!e.currentTarget.contains(e.target as Node) || isTextField(e.target)) return
  // The dialog marks every Esc as handled so it never closes, so Esc skips that check.
  if (e.key === "Escape") {
    if (backOut()) e.preventDefault()
    return
  }
  if (e.defaultPrevented) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  const ui = themeUi.get()
  if (mod && (key === "z" || e.code === "KeyZ")) {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (mod && (key === "y" || e.code === "KeyY")) {
    e.preventDefault()
    redo()
  } else if (mod && key === "s") {
    e.preventDefault()
    void save()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    themeUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, 1) })
  } else if (mod && key === "-") {
    e.preventDefault()
    themeUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, -1) })
  } else if (mod && key === "0") {
    e.preventDefault()
    themeUi.set({ zoom: null })
  } else if (!mod && ui.mode === "song" && (e.key === "PageDown" || e.key === "PageUp")) {
    e.preventDefault()
    stepSlide(e.key === "PageDown" ? 1 : -1)
  }
}

type Hint = [string, string]

const PANEL_HINTS: Record<ThemePanel, Hint[]> = {
  fonts: [
    ["Click", "Use this font"],
    ["Esc", "Close"],
  ],
  effects: [
    ["Click", "Use this effect"],
    ["Esc", "Close"],
  ],
  adjust: [
    ["Drag", "Set a slider"],
    ["Esc", "Close"],
  ],
  filters: [
    ["Click", "Use this filter"],
    ["Esc", "Close"],
  ],
}

/** The hint row under the slide: what the keys and mouse do right now. */
function useHints(): Hint[] {
  const menuOpen = useThemeUi((s) => s.menuOpen)
  const trial = useThemeUi((s) => !!s.trial)
  const compare = useThemeUi((s) => s.compare)
  const panel = useThemeUi((s) => s.panel)
  const sel = useThemeUi((s) => s.sel)
  const movePhoto = useThemeUi((s) => s.movePhoto)
  const looks = useThemeUi((s) => s.tab === "looks" && s.drawerOpen)
  const layouts = useThemeUi((s) => s.mode === "song" && s.tab === "layouts" && s.drawerOpen)
  const song = useThemeUi((s) => s.mode === "song")
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  if (menuOpen) return [["Esc", "Close"]]
  if (movePhoto)
    return [
      ["Drag", "Move the photo inside"],
      ["Arrow keys", "Nudge, Shift for more"],
      ["Esc", "Done"],
    ]
  if (trial)
    return [
      ["Hover", "Preview"],
      ["Click", "Try another look"],
      ["Esc", "Go back"],
    ]
  if (compare)
    return [
      ["Drag", "Move the split"],
      ["Esc", "Stop comparing"],
    ]
  if (panel) return PANEL_HINTS[panel]
  if (sel === "logo")
    return [
      ["Drag", "Move the logo"],
      ["Shift-drag a corner", "Keep its shape"],
      ["Right-click", "More options"],
    ]
  if (sel === "verse" || sel === "reference" || sel === "label")
    return [
      ["Drag", "Move"],
      ["Arrow keys", "Nudge, Shift for 10"],
      ["Right-click", "More options"],
    ]
  if (sel === "background" && picture)
    return [
      ["Double-click", "Move the photo inside"],
      ["Del", "Remove photo"],
      ["Esc", "Clear the pick"],
    ]
  if (sel === "background" || sel === "shade")
    return [
      ["Click the words", "Pick the text"],
      ["Esc", "Clear the pick"],
    ]
  if (looks)
    return [
      ["Hover", "Preview"],
      ["Click", "Try this look"],
      ["Ctrl Z", "Undo"],
    ]
  if (layouts)
    return [
      ["Hover", "Preview"],
      ["Click", "Use this layout"],
      ["Ctrl Z", "Undo"],
    ]
  if (song)
    return [
      ["Click", "Pick a layer"],
      ["PgDn PgUp", "Next or last slide"],
      ["Ctrl Z", "Undo"],
    ]
  return [
    ["Click", "Pick a layer"],
    ["Ctrl wheel", "Zoom"],
    ["Ctrl Z", "Undo"],
  ]
}

/** Its own component so a change of hint doesn't re-render the stage. */
function StageHints() {
  return <HintRow hints={useHints()} />
}

/** "Easy to read" or the amber "Hard to read" banner for the sample on show. */
function ReadabilityLine() {
  const name = useThemeUi((s) => (s.samples[s.sample] ?? s.samples[0])?.name ?? "")
  const result = useThemeUi((s) => s.readability[s.sample] ?? null)
  const skipped = useThemeUi((s) => s.readSkipped)
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  const previewing = useThemeUi((s) => !!s.trial)
  const shadeOn = useBroadcastStore((s) => !!s.draftTheme?.textBox.enabled)
  if (skipped) {
    return (
      <p className="text-[13px] text-text-2" role="status">
        Not checked · The readability check does not cover video
      </p>
    )
  }
  if (!result) {
    return (
      <p className="text-[13px] text-text-2" role="status">
        Checking how easy {name} is to read
      </p>
    )
  }
  if (result.ok) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2" role="status">
        <span aria-hidden className="size-2 rounded-full bg-text-2" />
        Easy to read · {name}
      </p>
    )
  }
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-3 rounded-full border border-warning/60 bg-warning/10 py-1 pr-1 pl-3"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      <span className="truncate text-[13px] text-text">
        <span className="font-semibold">Hard to read · {name}</span>
        <span className="text-text-2">
          {" "}
          · {picture ? "Darken the photo or add a shade" : "Change the text or background colour"}
        </span>
      </span>
      {!previewing &&
        (picture ? (
          <Button size="sm" variant="secondary" onClick={darkenPhoto}>
            Darken photo
          </Button>
        ) : !shadeOn ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              edit((t) => ({
                ...t,
                textBox: { ...t.textBox, enabled: true },
                layers: { ...t.layers, shade: { ...t.layers?.shade, hidden: false } },
              }))
              themeUi.set({ sel: "shade" })
            }}
          >
            Add a shade
          </Button>
        ) : null)}
    </div>
  )
}

function SampleChips() {
  const sample = useThemeUi((s) => s.sample)
  const results = useThemeUi((s) => s.readability)
  return (
    // Narrow stages drop "Try it with" and use short names. Past that the row
    // scrolls, so it never runs under the zoom controls.
    <div
      className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1"
      role="group"
      aria-label="Try it with"
    >
      <span aria-hidden className="shrink-0 text-[13px] text-text-2 @max-[56rem]/stage:hidden">
        Try it with
      </span>
      {SAMPLES.map((s, i) => {
        const bad = results[i] && !results[i].ok
        return (
          <Chip
            key={s.id}
            on={sample === i}
            className="h-8"
            aria-label={bad ? `${s.chip}, hard to read` : s.chip}
            onClick={() => themeUi.set({ sample: i })}
          >
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              {bad && <span aria-hidden className="size-2 rounded-full bg-warning" />}
              <span className="@max-[56rem]/stage:hidden">{s.chip}</span>
              <span className="hidden @max-[56rem]/stage:inline">{s.name}</span>
            </span>
          </Chip>
        )
      })}
    </div>
  )
}

const subscribeStage = (onChange: () => void) => {
  const a = useBroadcastStore.subscribe(onChange)
  const b = useThemeUi.subscribe(onChange)
  return () => {
    a()
    b()
  }
}

/** A page of the strip each way. */
function scrollStrip(list: HTMLElement, dir: 1 | -1) {
  list.scrollBy?.({ left: dir * Math.max(120, list.clientWidth * 0.8), behavior: "smooth" })
}

/**
 * Keep the strip's arrows and the picked slide in step with the scroll. The
 * arrows change through the DOM, so scrolling never renders React.
 */
function startStrip(node: HTMLDivElement): () => void {
  const list = node.querySelector<HTMLElement>("[data-strip-list]")
  const prev = node.querySelector<HTMLButtonElement>("[data-strip-prev]")
  const next = node.querySelector<HTMLButtonElement>("[data-strip-next]")
  if (!list || !prev || !next) return () => {}
  const update = () => {
    const max = list.scrollWidth - list.clientWidth
    const scrolls = max > 1
    prev.hidden = !scrolls
    next.hidden = !scrolls
    prev.disabled = list.scrollLeft <= 1
    next.disabled = list.scrollLeft >= max - 1
  }
  const ro = new ResizeObserver(update)
  ro.observe(list)
  list.addEventListener("scroll", update, { passive: true })
  const unUi = useThemeUi.subscribe((s, p) => {
    if (s.sample === p.sample && s.samples === p.samples) return
    const picked = list.querySelectorAll<HTMLElement>("[data-slide]")[s.sample]
    picked?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    update()
  })
  update()
  return () => {
    ro.disconnect()
    list.removeEventListener("scroll", update)
    unUi()
  }
}

const stripRef = (node: HTMLDivElement | null) => (node ? startStrip(node) : undefined)

const ARROW =
  "flex size-9 shrink-0 items-center justify-center rounded-full bg-control text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:opacity-40"

/**
 * The hymn's slides, in the order the output shows them, each drawn with the
 * theme on show. A thumb redraws only when something it shows changed.
 */
function PageStrip() {
  const samples = useThemeUi((s) => s.samples)
  const sample = useThemeUi((s) => s.sample)
  const results = useThemeUi((s) => s.readability)
  return (
    <div ref={stripRef} className="flex min-w-0 flex-1 items-center gap-2">
      <button
        type="button"
        data-strip-prev
        aria-label="Earlier slides"
        className={ARROW}
        onClick={(e) => {
          const list =
            e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-strip-list]")
          if (list) scrollStrip(list, -1)
        }}
      >
        <ChevronLeftIcon aria-hidden className="size-4" />
      </button>
      <div
        data-strip-list
        className="flex min-w-0 flex-1 items-start gap-2 overflow-x-auto py-1 [scrollbar-width:thin]"
        role="group"
        aria-label="Slides"
      >
        {samples.map((s, i) => {
          const bad = results[i] && !results[i].ok
          const chorus = isChorusSlide(s.verse)
          const on = sample === i
          return (
            <button
              key={s.id}
              type="button"
              data-slide
              aria-pressed={on}
              aria-label={`Slide ${s.name}${bad ? ", hard to read" : ""}`}
              onClick={() => showSlide(i)}
              className="flex shrink-0 flex-col items-center gap-1.5 rounded-tile p-1 outline-none hover:bg-control focus-visible:shadow-focus"
            >
              <span
                className={cn(
                  "relative overflow-hidden rounded-[6px] ring-1 ring-hairline",
                  on && "ring-2 ring-chalk",
                )}
              >
                <LiveThumb
                  verse={s.verse}
                  width={STRIP_THUMB}
                  current={onStage}
                  subscribe={subscribeStage}
                  depsOf={slideDeps}
                />
                {chorus && (
                  <span
                    aria-hidden
                    className="absolute top-1 left-1 rounded-[4px] bg-black/80 px-1.5 text-[11px] leading-4 font-medium text-white"
                  >
                    Chorus
                  </span>
                )}
                {bad && (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-1 ring-ink"
                  />
                )}
              </span>
              <span
                className={cn(
                  "text-[12px] leading-4 font-medium whitespace-nowrap",
                  on ? "text-text" : "text-text-2",
                )}
              >
                {s.name}
              </span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        data-strip-next
        aria-label="Later slides"
        className={ARROW}
        onClick={(e) => {
          const list =
            e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-strip-list]")
          if (list) scrollStrip(list, 1)
        }}
      >
        <ChevronRightIcon aria-hidden className="size-4" />
      </button>
    </div>
  )
}

/** Width of a strip thumb. 16:9, so 68 high. */
const STRIP_THUMB = 120

/** "All hymns", and the text picked on the slide: "All hymns · Verse text". */
function ScopeLine() {
  const part = useThemeUi((s) =>
    s.sel === "reference"
      ? "Title"
      : s.sel === "verse"
        ? chorusOnShow(s)
          ? "Chorus text"
          : "Verse text"
        : null,
  )
  return (
    <span
      className="flex min-w-0 items-center gap-2 pl-2 text-[14px] text-text"
      data-testid="hymn-scope"
    >
      <LayersIcon aria-hidden className="size-4 shrink-0 text-text-2" />
      <span className="truncate">
        All hymns
        {part && <span className="text-text-2"> · {part}</span>}
      </span>
    </span>
  )
}

/** Runs the theme's transition on the stage from black, as the output would air it. */
function PlayButton() {
  return (
    <Button variant="outline" size="sm" className="shrink-0" onClick={playTransition}>
      <PlayIcon />
      <span className="@max-[40rem]/stage:sr-only">Play transition</span>
    </Button>
  )
}

function ZoomControls() {
  const zoom = useThemeUi((s) => s.zoom)
  const fit = useThemeUi((s) => s.fitScale)
  const k = zoom ?? fit
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Zoom">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        onClick={() => themeUi.set({ zoom: stepZoom(k, -1) })}
      >
        <MinusIcon />
      </Button>
      <span className="w-12 text-center text-[13px] text-text-2 tabular-nums">
        {Math.round(k * 100)}%
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        onClick={() => themeUi.set({ zoom: stepZoom(k, 1) })}
      >
        <PlusIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={zoom === null}
        onClick={() => themeUi.set({ zoom: null })}
      >
        Fit
      </Button>
    </div>
  )
}

function Stage({ kind }: { kind: ThemeMode }) {
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const song = kind === "song"
  return (
    <main
      aria-label="Theme"
      className="@container/stage flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      {song ? (
        // The Song designer puts its toolbar over the slide, beside the fit chip.
        <div className="flex h-16 shrink-0 items-center justify-between gap-3 px-4">
          <ScopeLine />
          <HymnPicker />
        </div>
      ) : (
        // Under 1200px the toolbar narrows, the screen name goes and the edge
        // guide keeps its box and an icon, with its name in a tooltip.
        <div
          data-testid="stage-top-row"
          className="flex h-[72px] shrink-0 items-center justify-between gap-3 px-4 @min-[1200px]/stage:grid @min-[1200px]/stage:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
        >
          <span className="hidden truncate pl-2 text-[13px] text-text-2 @min-[1200px]/stage:block">
            Main screen · 16:9
          </span>
          <ThemeToolbar />
          <Tip label="Screen edge guide" side="bottom">
            <label className="flex shrink-0 items-center justify-end gap-2 text-[13px] text-text-2">
              <input
                type="checkbox"
                checked={edgeGuide}
                onChange={(e) => themeUi.set({ edgeGuide: e.target.checked })}
                className="size-4 accent-[var(--color-action)] outline-none focus-visible:shadow-focus"
              />
              <ScanIcon className="size-4 @min-[1200px]/stage:hidden" aria-hidden />
              <span className="@max-[1200px]/stage:sr-only">Screen edge guide</span>
            </label>
          </Tip>
        </div>
      )}
      <ThemeStage toolbar={song ? <ThemeToolbar /> : undefined} />
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-4 px-6 py-1">
        <StageHints />
        <ReadabilityLine />
      </div>
      <div
        data-testid="stage-bottom-bar"
        className={cn(
          "flex shrink-0 items-center gap-3 border-t border-hairline px-6 @max-[40rem]/stage:px-3",
          song ? "py-2" : "h-14",
        )}
      >
        {song ? <PageStrip /> : <SampleChips />}
        {!song && <PlayButton />}
        <ZoomControls />
      </div>
    </main>
  )
}

type DesignerTab = ThemeMode | "presentation"

const KIND_NAMES: Record<DesignerTab, string> = {
  scripture: "Scripture",
  song: "Song",
  presentation: "Presentation",
}

/**
 * Move to another kind of theme. Scripture and Song open their default theme
 * here; Presentation keeps its own designer. Unsaved changes are dropped, so
 * callers ask first.
 */
function switchKind(to: DesignerTab) {
  leaveLook()
  const s = bs()
  if (to === "presentation") {
    s.discardDraft()
  } else {
    const id = to === "song" ? s.songThemeId : s.scriptureThemeId
    const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
    if (theme) s.startEditing(theme.id)
  }
  s.setDesignerTab(to)
  // An unsaved draft may have been on the output. Put the saved theme back.
  bs().syncProgramToOutput()
}

function KindSwitch({ kind, onSwitch }: { kind: ThemeMode; onSwitch: (to: DesignerTab) => void }) {
  return (
    <StudioMenu
      title="Theme for"
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
      trigger={
        <Button variant="secondary" size="sm" className="border-transparent">
          {KIND_NAMES[kind]}
          <ChevronDownIcon />
        </Button>
      }
      spec={(["scripture", "song", "presentation"] as const).map((k) => ({
        label: KIND_NAMES[k],
        checked: k === kind,
        onSelect: () => k !== kind && onSwitch(k),
      }))}
    />
  )
}

/**
 * A question over the studio. It is modal: focus stays inside, the studio
 * behind it is hidden from assistive tech and takes no clicks, and Esc
 * answers no. The button marked `data-autofocus` takes focus when it opens.
 */
function StudioConfirm({
  open,
  title,
  body,
  onCancel,
  children,
}: {
  open: boolean
  title: string
  body: string
  onCancel: () => void
  children: ReactNode
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-ink/60" />
        <DialogPrimitive.Content
          role="alertdialog"
          aria-modal="true"
          onOpenAutoFocus={(e) => {
            const first = e.currentTarget as HTMLElement | null
            const pick = first?.querySelector<HTMLElement>("[data-autofocus]")
            if (!pick) return
            e.preventDefault()
            pick.focus()
          }}
          className="fixed top-1/2 left-1/2 z-[60] w-[420px] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface p-6 text-text shadow-lifted outline-none"
        >
          <DialogPrimitive.Title className="font-display text-[22px] font-semibold">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="mt-2 text-[14px] text-text-2">
            {body}
          </DialogPrimitive.Description>
          <div className="mt-6 flex justify-end gap-2">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** Asks before leaving with unsaved changes, then does what was asked. */
function LeaveConfirm() {
  const open = useThemeUi((s) => s.confirm === "leave")
  const answer = (saveFirst: boolean) => {
    const go = themeUi.get().afterLeave
    themeUi.set({ confirm: null, afterLeave: null })
    if (saveFirst) {
      // A look on trial is never saved, so end it and save the draft under it.
      leaveLook()
      // Leave once the theme is on disk, or when a write already out took it
      // there. A failed write keeps the draft unsaved and the Studio open.
      void save().then((ok) => (ok || !isDirty()) && go?.())
      return
    }
    go?.()
  }
  return (
    <StudioConfirm
      open={open}
      title="Save changes to this theme?"
      body="Leaving without saving puts the theme back as it was."
      onCancel={() => themeUi.set({ confirm: null, afterLeave: null })}
    >
      <Button variant="ghost" onClick={() => themeUi.set({ confirm: null, afterLeave: null })}>
        Keep editing
      </Button>
      <Button variant="outline" onClick={() => answer(false)}>
        Don&apos;t save
      </Button>
      {/* The studio's only way out with changes, so it takes focus. */}
      <Button data-autofocus onClick={() => answer(true)}>
        Save and leave
      </Button>
    </StudioConfirm>
  )
}

/** Asks before deleting a saved theme. */
function DeleteConfirm() {
  const id = useThemeUi((s) => s.deleting)
  const theme = useBroadcastStore((s) => s.themes.find((t) => t.id === id) ?? null)
  const inUse = useBroadcastStore(
    (s) => !!id && (s.scriptureThemeId === id || s.songThemeId === id),
  )
  const body = inUse
    ? "It is a default now, so the first built-in theme takes its place. This can't be undone."
    : "This can't be undone."
  return (
    <StudioConfirm
      open={!!theme}
      title={`Delete ${theme?.name ?? "this theme"}?`}
      body={body}
      onCancel={() => themeUi.set({ deleting: null })}
    >
      <Button variant="ghost" data-autofocus onClick={() => themeUi.set({ deleting: null })}>
        Keep it
      </Button>
      <Button onClick={() => theme && deleteTheme(theme.id)}>Delete theme</Button>
    </StudioConfirm>
  )
}

function hardCount(results: ({ ok: boolean } | null)[], song: boolean): string | null {
  const n = results.filter((r) => r && !r.ok).length
  if (!n) return null
  const [one, many] = song ? ["slide", "slides"] : ["verse", "verses"]
  return `${n} hard-to-read ${n === 1 ? one : many}`
}

/**
 * Full-screen theme designer for Scripture or Song themes. Open while the
 * designer is on that tab. Give it a `key` of the kind, so a switch starts a
 * new session.
 */
export function ThemeStudio({
  kind = "scripture",
  onCloseAutoFocus,
}: {
  kind?: ThemeMode
  /** Where focus goes when the studio closes, if not where it was when it opened. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const song = kind === "song"
  const isOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const name = useBroadcastStore((s) => s.draftTheme?.name ?? "")
  const builtin = useBroadcastStore((s) => !!s.draftTheme?.builtin)
  const canUndo = useThemeUi((s) => s.past.length > 0)
  const canRedo = useThemeUi((s) => s.future.length > 0)
  const tab = useThemeUi((s) => s.tab)
  const drawerOpen = useThemeUi((s) => s.drawerOpen)
  const panel = useThemeUi((s) => s.panel)
  const previewing = useThemeUi((s) => !!s.trial)
  const warning = useThemeUi((s) => hardCount(s.readability, song))
  const saved = useThemeUi((s) => s.savedDraft)
  const saving = useThemeUi((s) => s.saving)
  // A boolean, so a slider drag doesn't re-render the whole studio.
  const dirty = useBroadcastStore((s) => !!s.draftTheme && s.draftTheme !== saved)
  const isDefault = useBroadcastStore(
    (s) => !!s.draftTheme && s.draftTheme.id === (song ? s.songThemeId : s.scriptureThemeId),
  )

  // On our own element, not the Radix content: Radix rebuilds its composed ref
  // on each render, which would stop Play and the hover every time.
  const bodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      return startStudio(kind)
    },
    [kind],
  )
  const leave = () => {
    leaveLook()
    bs().setDesignerOpen(false)
    // The draft is gone, so photos only it used can go.
    const { themes } = bs()
    trimCanvasImages(themes)
    trimReadCache(themes)
    usePresentationStore.getState().closeThemeDesigner()
  }
  const back = () => askToLeave(leave)
  const askSwitch = (to: DesignerTab) => askToLeave(() => switchKind(to))

  const doneWhy = previewing
    ? "Use or go back first"
    : saving === "saving"
      ? "Saving"
      : !dirty
        ? "No changes to save"
        : null
  const kindName = song ? "Song theme" : "Scripture theme"
  // Saving a built-in makes the copy the default, so it is used too.
  const used = builtin || isDefault
  const status = builtin
    ? `${kindName} · Saving makes your own copy`
    : !isDefault
      ? `${kindName} · Not the default`
      : song
        ? "Song theme · Used for all hymns"
        : kindName

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && back()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-studio-root
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          // The session starts in the body's ref callback, so focus stays put.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onCloseAutoFocus={onCloseAutoFocus}
          onKeyDown={onStudioKey}
        >
          <DialogPrimitive.Title className="sr-only">
            {song ? "Song theme studio" : "Scripture theme studio"}
          </DialogPrimitive.Title>
          {/* The Studio's top bar is 72px, so the notices sit 8px below it. */}
          <DialogNotices className={cn(FLOATING_NOTICES, "top-20 max-h-[calc(100%-88px)]")} />
          <StudioTopBar
            name={name}
            onRename={(n) => bs().updateDraft({ name: n })}
            status={status}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            saveState={
              previewing
                ? "trial"
                : saving === "saving"
                  ? "saving"
                  : !dirty
                    ? "saved"
                    : saving === "failed"
                      ? "failed"
                      : "unsaved"
            }
            onDone={() => void save()}
            doneLabel={song && used ? "Save for all hymns" : "Save theme"}
            doneDisabledReason={doneWhy}
            warning={warning}
          >
            <KindSwitch kind={kind} onSwitch={askSwitch} />
          </StudioTopBar>
          <div ref={bodyRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            <StudioRail
              tabs={song ? SONG_TABS : SCRIPTURE_TABS}
              value={tab}
              open={drawerOpen && !panel}
              onSelect={(t) => themeUi.openTab(t)}
            />
            {drawerOpen && !panel && <ThemeDrawer />}
            <Stage kind={kind} />
            <ThemeSidePanel />
          </div>
          <LeaveConfirm />
          <DeleteConfirm />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
