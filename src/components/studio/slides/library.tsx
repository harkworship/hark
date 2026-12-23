/**
 * The library drawer: templates, elements, text styles, the operator's own
 * uploads, backgrounds and the layer list. Everything here adds to or changes
 * the slide in one undo step.
 */
import { useMemo, useState, type DragEvent, type KeyboardEvent } from "react"
import {
  EyeIcon,
  EyeOffIcon,
  FilmIcon,
  GripVerticalIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  PaletteIcon,
  PlusIcon,
  ShapesIcon,
  SlidersHorizontalIcon,
  TypeIcon,
  UploadIcon,
  Volume2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { usePresentationStore } from "@/stores/presentation-store"
import type {
  SlideBackground,
  SlideElement,
  SlideGradient,
  SlideMaster,
} from "@/types/presentation"
import type { MediaItem, PresentationTheme } from "@/types"
import { notify } from "@/engine/notify"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { presentationThemes } from "@/lib/summary-theme"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { playable } from "@/lib/playable"
import { reflowSlideElements } from "@/lib/screen-geometry"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Helper, Section, StudioDrawer, Tip } from "../shell"
import { Swatch } from "../colour-picker"
import { DEFAULT_SWATCHES } from "../colour"
import { gradientFrom, sameGradient } from "../gradient"
import { act, select } from "./actions"
import { elementLabel, moveLayer, toggleLockEls } from "./ops"
import { useActiveSlide, useCurrentElements, useThemeMode } from "./hooks"
import { ThemesTab } from "../pres-theme/themes-drawer"
import { SummaryRolesSection } from "../pres-theme/summary-roles"
import {
  ELEMENTS,
  TEMPLATES,
  TEXT_STYLES,
  buildTemplate,
  templateSlide,
  textStyleEl,
  type SlideTemplate,
} from "./templates"
import { previewTemplate } from "./template-preview"
import { studioUi, useStudioUi, type LibraryTab } from "./studio-ui"

const ps = () => usePresentationStore.getState()

const TITLES: Record<LibraryTab, string> = {
  themes: "Themes",
  templates: "Templates",
  elements: "Elements",
  text: "Text",
  uploads: "Uploads",
  background: "Background",
  layers: "Layers",
}

export function StudioLibrary() {
  const tab = useStudioUi((s) => s.tab)
  return (
    <StudioDrawer title={TITLES[tab]} onCollapse={() => studioUi.set({ drawerOpen: false })}>
      {tab === "themes" && <ThemesTab />}
      {tab === "templates" && <TemplatesTab />}
      {tab === "elements" && <ElementsTab />}
      {tab === "text" && <TextTab />}
      {tab === "uploads" && <UploadsTab />}
      {tab === "background" && <BackgroundTab />}
      {tab === "layers" && <LayersTab />}
    </StudioDrawer>
  )
}

// Templates

function TemplateTile({
  t,
  master,
  size,
}: {
  t: SlideTemplate
  master: SlideMaster
  size: { w: number; h: number }
}) {
  const preview = useMemo(
    () => flattenForDisplay({ id: t.id, ...buildTemplate(t, master, size) }, master, size),
    [t, master, size],
  )
  const on = useStudioUi((s) => s.templatePreview?.name === t.name)
  const addAsSlide = () => {
    const s = ps()
    if (!s.draft) return
    s.insertSlide(s.activeSlideId, templateSlide(t, s.draft.master, s.draft.size))
  }
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={(e) => (e.shiftKey ? addAsSlide() : previewTemplate(t))}
        aria-pressed={on}
        aria-label={`Try ${t.name} on this slide`}
        style={{ aspectRatio: `${size.w} / ${size.h}` }}
        className={cn(
          "block w-full overflow-hidden rounded-md bg-ink outline-none focus-visible:shadow-focus",
          on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
        )}
      >
        <ScaledSlideView slide={preview} className="size-full" />
      </button>
      <div className="mt-1.5 text-compact text-text-2">{t.name}</div>
      <Tip label="Add as a new slide">
        <button
          type="button"
          aria-label={`Add ${t.name} as a new slide`}
          onClick={addAsSlide}
          className="absolute top-1.5 right-1.5 flex size-8 items-center justify-center rounded-full bg-chalk text-ink opacity-0 shadow-lifted outline-none group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:shadow-focus"
        >
          <PlusIcon className="size-4" />
        </button>
      </Tip>
    </div>
  )
}

function TemplatesTab() {
  const master = usePresentationStore((s) => s.draft?.master)
  const size = usePresentationStore((s) => s.draft?.size)
  const masterMode = usePresentationStore((s) => s.masterMode)
  if (!master || !size) return null
  if (masterMode) return <Helper>Templates fill a slide. Leave the master to use them.</Helper>
  return (
    <>
      <Helper>Click to try one on this slide. Shift-click or the + adds it as a new slide.</Helper>
      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-4">
        {TEMPLATES.map((t) => (
          <TemplateTile key={t.id} t={t} master={master} size={size} />
        ))}
      </div>
    </>
  )
}

// Elements and text

function ElementsTab() {
  // Only the shape defaults, so an edit on the stage doesn't redraw the tiles.
  const d = usePresentationStore((s) => s.draft?.master.shapeDefaults)
  if (!d) return null
  return (
    <Section title="Shapes">
      <div className="grid grid-cols-3 gap-3">
        {ELEMENTS.map((e) => {
          const shape = e.make(d)
          return (
            <button
              key={e.id}
              type="button"
              onClick={() => {
                const size = ps().draft?.size ?? { w: SLIDE_W, h: SLIDE_H }
                ps().addElements(reflowSlideElements([e.make(d)], { w: SLIDE_W, h: SLIDE_H }, size))
              }}
              aria-label={`Add ${e.label.toLowerCase()}`}
              className="flex flex-col items-center gap-1.5 rounded-tile outline-none focus-visible:shadow-focus"
            >
              <span className="flex aspect-square w-full items-center justify-center rounded-lg bg-control hover:bg-control-hover">
                <ShapeIcon el={shape} />
              </span>
              <span className="text-compact text-text-2">{e.label}</span>
            </button>
          )
        })}
      </div>
      <Helper>
        New shapes start with the theme's default fill, stroke and corners. A shape that sets its
        own keeps it.
      </Helper>
    </Section>
  )
}

/** A small drawing of a shape preset, in its own proportions. */
function ShapeIcon({ el }: { el: ReturnType<(typeof ELEMENTS)[number]["make"]> }) {
  const max = Math.max(el.w, el.h)
  const w = (el.w / max) * 44
  const h = Math.max(3, (el.h / max) * 44)
  const filled = el.fill !== "transparent"
  return (
    <span
      aria-hidden
      style={{
        width: w,
        height: el.shape === "line" ? 3 : h,
        borderRadius: el.shape === "ellipse" ? "50%" : (el.radius / max) * 44,
        background: filled ? "var(--color-text-2)" : "transparent",
        border: filled ? undefined : "2px solid var(--color-text-2)",
        opacity: el.opacity < 1 ? 0.6 : 1,
      }}
    />
  )
}

function TextTab() {
  const master = usePresentationStore((s) => s.draft?.master)
  const summary = usePresentationStore(
    (s) => s.themeDraftKind === "summary" && s.themeEditingId !== null,
  )
  if (!master) return null
  if (summary) return <SummaryRolesSection />
  const font = master.textDefaults.fontFamily ?? "Inter, sans-serif"
  return (
    <div className="flex flex-col gap-2">
      {TEXT_STYLES.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => {
            const { draft, masterMode, activeSlideId, addElements } = ps()
            const size = draft?.size ?? { w: SLIDE_W, h: SLIDE_H }
            const slide = masterMode ? undefined : draft?.slides.find((x) => x.id === activeSlideId)
            addElements([textStyleEl(t, master, size, slide)])
          }}
          className="flex min-h-12 items-center rounded-md bg-control px-4 py-2 text-left text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
          style={{
            fontFamily: font,
            fontSize: t.preview,
            fontWeight: t.make(master.textDefaults).fontWeight,
          }}
        >
          {t.label}
        </button>
      ))}
      <Helper>Double-click a text box on the slide to type in it.</Helper>
    </div>
  )
}

// Uploads

function loadSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => resolve({ w: 0, h: 0 })
    img.src = src
  })
}

async function addMedia(m: MediaItem) {
  if (m.kind === "video") {
    ps().addVideo(m.src, m.path)
    return
  }
  // The photo goes where the operator picked it, even if they move on while
  // its size loads. It is dropped when that deck or slide is gone.
  const { draft, masterMode, activeSlideId } = ps()
  if (!draft) return
  const { w, h } = await loadSize(m.src)
  if (ps().draft?.id !== draft.id) return
  ps().addImage(m.src, w, h, { masterMode, slideId: activeSlideId })
}

function MediaGrid({
  items,
  onPick,
  label,
}: {
  items: MediaItem[]
  onPick: (m: MediaItem) => void
  label: (m: MediaItem) => string
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => onPick(m)}
          aria-label={label(m)}
          className="relative aspect-video overflow-hidden rounded-sm bg-ink outline-none focus-visible:shadow-focus"
        >
          {m.kind === "image" ? (
            <img
              src={m.src}
              alt=""
              loading="lazy"
              draggable={false}
              className="size-full object-cover"
            />
          ) : (
            <video
              src={playable(m.src)}
              muted
              preload="metadata"
              className="size-full object-cover"
            />
          )}
          {m.kind === "video" && (
            <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-ink/80 px-2 py-0.5 text-xs text-text">
              <FilmIcon className="size-3" aria-hidden /> Video
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

function UploadsTab() {
  const { items, importFiles } = useMedia()
  return (
    <>
      <Button variant="secondary" className="w-full" onClick={() => void importFiles()}>
        <UploadIcon />
        Add your photos and videos
      </Button>
      {items.length === 0 ? (
        <Helper>
          Your media library is empty. Photos and videos you add show here and in the Media tab.
        </Helper>
      ) : (
        <div className="mt-4">
          <MediaGrid
            items={items}
            onPick={(m) => void addMedia(m)}
            label={(m) => `Add ${m.name} to the slide`}
          />
        </div>
      )}
    </>
  )
}

// Background

function ThemeTile({ theme, on }: { theme: PresentationTheme; on: boolean }) {
  const slide = useMemo(
    () =>
      flattenForDisplay(
        { id: `theme-${theme.id}`, background: theme.master.background, elements: [] },
        theme.master,
      ),
    [theme],
  )
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Use the ${theme.name} theme on every slide`}
      onClick={() => ps().applyTheme(theme.id)}
      className="text-left outline-none focus-visible:[&>span:first-child]:shadow-focus"
    >
      <span
        className={cn(
          "relative block aspect-video overflow-hidden rounded-sm bg-ink",
          on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
        )}
      >
        <ScaledSlideView slide={slide} className="absolute inset-0" />
      </span>
      <span className="mt-1 block truncate text-compact text-text-2">{theme.name}</span>
    </button>
  )
}

/** How long the Undo for Update theme stays in the island. */
const UPDATE_UNDO_MS = 20_000

/** Save the deck's look over a theme. Deck undo leaves themes alone, so this has an Undo of its own. */
function updateTheme(before: PresentationTheme) {
  ps().overwriteTheme(before.id)
  const after = ps().themes.find((t) => t.id === before.id)
  if (!after) return
  notify.success(`Updated ${before.name}`, {
    id: "deck-theme-updated",
    ms: UPDATE_UNDO_MS,
    action: {
      label: "Undo",
      run: () => {
        if (!ps().restoreTheme(before, after))
          notify.info("Could not undo", { detail: "The theme has changed since." })
      },
    },
  })
}

/** Deck themes: a master with its background, fonts and overlays. */
function ThemesSection() {
  const allThemes = usePresentationStore((s) => s.themes)
  const themes = useMemo(() => presentationThemes(allThemes), [allThemes])
  const activeThemeId = usePresentationStore((s) => s.activeThemeId)
  const title = usePresentationStore((s) => s.draft?.title ?? "")
  const active = themes.find((t) => t.id === activeThemeId)
  const canUpdate = !!active && !active.builtin
  return (
    <Section
      title="Deck themes"
      action={
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            if (canUpdate && active) {
              updateTheme(active)
            } else {
              ps().saveMasterAsTheme(title || "My theme")
              notify.success("Saved as a theme")
            }
          }}
        >
          {canUpdate ? "Update theme" : "Save as theme"}
        </Button>
      }
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-3">
        {themes.map((t) => (
          <ThemeTile key={t.id} theme={t} on={t.id === activeThemeId} />
        ))}
      </div>
      <Helper>A theme sets the master. A slide with its own background keeps it.</Helper>
    </Section>
  )
}

const GRADIENTS: SlideGradient[] = [
  {
    type: "linear",
    angle: 135,
    stops: [
      { color: "#0b1d3a", position: 0 },
      { color: "#000000", position: 100 },
    ],
  },
  {
    type: "linear",
    angle: 160,
    stops: [
      { color: "#1f2a44", position: 0 },
      { color: "#5b3fa0", position: 100 },
    ],
  },
  {
    type: "linear",
    angle: 180,
    stops: [
      { color: "#0f3d3e", position: 0 },
      { color: "#0b0b0b", position: 100 },
    ],
  },
  {
    type: "linear",
    angle: 135,
    stops: [
      { color: "#4a3426", position: 0 },
      { color: "#d9b38c", position: 100 },
    ],
  },
  {
    type: "radial",
    angle: 0,
    stops: [
      { color: "#2b2b2b", position: 0 },
      { color: "#000000", position: 100 },
    ],
  },
  {
    type: "linear",
    angle: 120,
    stops: [
      { color: "#7a1f1f", position: 0 },
      { color: "#ff6b4a", position: 100 },
    ],
  },
]

function BackgroundTab() {
  const { items, importFiles } = useMedia()
  const slide = useActiveSlide()
  const master = usePresentationStore((s) => s.draft?.master)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const themeMode = useThemeMode()
  const bg = masterMode ? master?.background : slide?.background
  if (!bg) return null
  const set = (patch: Partial<SlideBackground>) => ps().setSlideBackground({ ...bg, ...patch })
  const current = bg.type === "gradient" && bg.gradient ? bg.gradient : null
  const gradientBackground = (g: SlideGradient): Partial<SlideBackground> => ({
    type: "gradient",
    gradient: g,
    color: g.stops[0]!.color,
  })
  const images = items.filter((m) => m.kind === "image")
  const videos = items.filter((m) => m.kind === "video")

  return (
    <>
      <Section title="Colours">
        <div className="flex flex-wrap gap-2">
          <Tip label="Pick any colour">
            <button
              type="button"
              onClick={() => studioUi.openColour("background")}
              aria-label="Pick any colour"
              className="flex size-9 items-center justify-center rounded-full bg-control text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
            >
              <PaletteIcon className="size-4" />
            </button>
          </Tip>
          {DEFAULT_SWATCHES.slice(0, 17).map((c) => (
            <Swatch
              key={c}
              colour={c}
              on={bg.type === "solid" && bg.color.toLowerCase() === c}
              onPick={(color) => set({ type: "solid", color })}
            />
          ))}
        </div>
      </Section>
      <Section
        title="Gradients"
        action={
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              if (!current) set(gradientBackground(gradientFrom(bg.color)))
              studioUi.openColour("background")
            }}
          >
            {current ? <SlidersHorizontalIcon /> : <PlusIcon />}
            {current ? "Edit" : "Make your own"}
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-2">
          {GRADIENTS.map((g, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Gradient ${i + 1}`}
              aria-pressed={!!current && sameGradient(current, g)}
              onClick={() => set(gradientBackground(g))}
              className={cn(
                "aspect-video rounded-sm outline-none focus-visible:shadow-focus",
                current &&
                  sameGradient(current, g) &&
                  "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
              )}
              style={slideBackgroundStyle({
                type: "gradient",
                color: g.stops[0]!.color,
                gradient: g,
              })}
            />
          ))}
        </div>
      </Section>
      <Section
        title="Your photos"
        action={
          <Button variant="ghost" size="xs" onClick={() => void importFiles()}>
            <UploadIcon /> Add
          </Button>
        }
      >
        {images.length === 0 ? (
          <Helper>No photos yet.</Helper>
        ) : (
          <MediaGrid
            items={images}
            label={(m) => `Use ${m.name} as the background`}
            onPick={(m) => set({ type: "image", image: { src: m.src, fit: "cover" } })}
          />
        )}
      </Section>
      <Section title="Video loops">
        {videos.length === 0 ? (
          <Helper>No videos yet. Add one above and it can loop behind the words.</Helper>
        ) : (
          <MediaGrid
            items={videos}
            label={(m) => `Use ${m.name} as a looping background`}
            onPick={(m) =>
              set({
                type: "video",
                video: { path: m.path, src: m.src, fit: "cover", loop: true, mute: true },
              })
            }
          />
        )}
      </Section>
      {!masterMode && (
        <Button
          variant="secondary"
          className="mt-5 w-full"
          onClick={() => ps().setBackgroundOnAll(bg)}
        >
          Use this background on every slide
        </Button>
      )}
      {/* Deck themes apply a master to a deck. The theme Studio edits one. */}
      {!themeMode && <ThemesSection />}
    </>
  )
}

// Layers

function layerIcon(el: SlideElement) {
  if (el.type === "text") return TypeIcon
  if (el.type === "image") return ImageIcon
  if (el.type === "video") return FilmIcon
  if (el.type === "audio") return Volume2Icon
  return ShapesIcon
}

function LayersTab() {
  const elements = useCurrentElements()
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const rows = [...elements].sort((a, b) => b.zIndex - a.zIndex)

  if (rows.length === 0)
    return <Helper>Nothing on this slide yet. Add text, a shape or a photo.</Helper>

  const onDragOver = (e: DragEvent, i: number) => {
    if (!dragId) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect()
    setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
  }
  const onDrop = () => {
    if (dragId && dropAt !== null) {
      const from = rows.findIndex((x) => x.id === dragId)
      const to = dropAt > from ? dropAt - 1 : dropAt
      if (to !== from) ps().commitElements((els) => moveLayer(els, dragId, to))
    }
    setDragId(null)
    setDropAt(null)
  }
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, el: SlideElement, i: number) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      // The same as Delete on the canvas, for the row that has focus.
      e.preventDefault()
      e.stopPropagation()
      if (el.locked) return
      // Focus moves to a neighbour first, so it stays in the list.
      const near = rows[i + 1] ?? rows[i - 1]
      if (near) document.querySelector<HTMLElement>(`[data-layer="${near.id}"]`)?.focus()
      select([el.id])
      act.remove()
      return
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
    e.preventDefault()
    e.stopPropagation()
    if (e.altKey) {
      // Alt with an arrow moves the layer itself, and focus follows it.
      select([el.id])
      act.stack(e.key === "ArrowUp" ? "forward" : "backward")
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-layer="${el.id}"]`)?.focus(),
      )
      return
    }
    const next = rows[i + (e.key === "ArrowUp" ? -1 : 1)]
    if (next) document.querySelector<HTMLElement>(`[data-layer="${next.id}"]`)?.focus()
  }

  return (
    <>
      <ul
        aria-label="Layers, top first"
        className="flex flex-col gap-1"
        onDragLeave={(e) => e.currentTarget === e.target && setDropAt(null)}
      >
        {rows.map((el, i) => {
          const Icon = layerIcon(el)
          const on = selectedIds.includes(el.id)
          return (
            <li
              key={el.id}
              draggable
              onDragStart={(e) => {
                setDragId(el.id)
                e.dataTransfer.effectAllowed = "move"
              }}
              onDragEnd={() => {
                setDragId(null)
                setDropAt(null)
              }}
              onDragOver={(e) => onDragOver(e, i)}
              onDrop={onDrop}
              className={cn(
                "relative flex h-12 items-center gap-1 rounded-md pr-1 pl-1.5",
                on ? "bg-control-hover" : "hover:bg-control",
                dragId === el.id && "opacity-50",
              )}
            >
              {dropAt === i && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 right-2 left-2 h-0.5 rounded bg-action"
                />
              )}
              {dropAt === i + 1 && i === rows.length - 1 && (
                <span
                  aria-hidden
                  className="absolute right-2 -bottom-0.5 left-2 h-0.5 rounded bg-action"
                />
              )}
              <GripVerticalIcon className="size-4 shrink-0 cursor-grab text-text-3" aria-hidden />
              <button
                type="button"
                data-layer={el.id}
                aria-pressed={on}
                aria-label={`${elementLabel(el)}${el.hidden ? ", hidden" : ""}${el.locked ? ", locked" : ""}. Alt and arrows move it up or down.`}
                onClick={(e) => {
                  const cur = ps().selectedIds
                  if (e.shiftKey) select(on ? cur.filter((x) => x !== el.id) : [...cur, el.id])
                  else select([el.id])
                }}
                onKeyDown={(e) => onKey(e, el, i)}
                className={cn(
                  "flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 text-left text-[14px] text-text outline-none focus-visible:shadow-focus",
                  el.hidden && "text-text-3",
                )}
              >
                <Icon className="size-4 shrink-0 text-text-2" aria-hidden />
                <span className="truncate">{elementLabel(el)}</span>
              </button>
              <Tip label={el.hidden ? "Show" : "Hide"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={el.hidden ? `Show ${elementLabel(el)}` : `Hide ${elementLabel(el)}`}
                  onClick={() => act.hide([el.id])}
                >
                  {el.hidden ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </Tip>
              <Tip label={el.locked ? "Unlock" : "Lock"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={el.locked ? `Unlock ${elementLabel(el)}` : `Lock ${elementLabel(el)}`}
                  onClick={() => ps().commitElements((els) => toggleLockEls(els, [el.id]))}
                >
                  {el.locked ? <LockIcon /> : <LockOpenIcon />}
                </Button>
              </Tip>
            </li>
          )
        })}
      </ul>
      <Helper>Drag to restack. Top of the list is in front.</Helper>
    </>
  )
}
