import { PaletteIcon, PlusIcon, SlidersHorizontalIcon, UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useMedia } from "@/hooks/use-media"
import { usePresentationStore } from "@/stores/presentation-store"
import type { MediaItem } from "@/types"
import type { SlideBackground, SlideGradient } from "@/types/presentation"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { Helper, Section, Tip } from "../../shell"
import { Swatch } from "../../colour-picker"
import { DEFAULT_SWATCHES } from "../../colour"
import { gradientFrom, sameGradient } from "../../gradient"
import { useActiveSlide, useThemeMode } from "../hooks"
import { studioUi } from "../studio-ui"
import { ps } from "../toolbars/panels-behind"
import { readPhoto } from "./read-photo"
import { MediaGrid } from "./uploads-tab"
import { ThemesSection } from "./deck-themes"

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

let picks = 0
/** The photos {@link setPhoto} put up, each with the turn it was picked in. */
const photoTurns = new WeakMap<SlideBackground, number>()

/**
 * Put a photo behind the slide it was picked for, unless `bg` has been changed
 * there since. A photo picked before this one gives way, whichever loads first.
 */
async function setPhoto(m: MediaItem, bg: SlideBackground) {
  const turn = ++picks
  const { draft, masterMode, activeSlideId: slideId } = ps()
  if (!(await readPhoto(m))) return
  const there = () => {
    const now = ps().draft
    if (now?.id !== draft?.id) return undefined
    return (masterMode ? now?.master : now?.slides.find((x) => x.id === slideId))?.background
  }
  const old = there()
  if (!old || (old !== bg && (photoTurns.get(old) ?? turn) >= turn)) return
  const photo = { ...bg, type: "image" as const, image: { src: m.src, fit: "cover" as const } }
  ps().setSlideBackground(photo, true, { masterMode, slideId })
  photoTurns.set(there()!, turn)
}

export function BackgroundTab() {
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
            onPick={(m) => void setPhoto(m, bg)}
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
