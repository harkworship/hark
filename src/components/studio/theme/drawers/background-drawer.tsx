/** Background: a colour, a gradient, a photo or a video. */
import type { SlideGradient } from "@/types/presentation"
import {
  edit,
  editorGradient,
  pickPhoto,
  setPhoto,
  pickVideo,
  setBackground,
  colourEdit,
  themeColours,
  draft,
  setBackgroundGradient,
  themeGradientCss,
  pictureWord,
} from "../actions"
import { useBroadcastStore } from "@/stores"
import { useThemeUi, themeUi } from "../studio-ui"
import { useBrandStore } from "@/stores/brand-store"
import { useState } from "react"
import { DEFAULT_SWATCHES } from "../../colour"
import { Section, StudioPopover, Helper } from "../../shell"
import { Button } from "@/components/ui/button"
import { UploadIcon, FilmIcon, SlidersHorizontalIcon, PlusIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { ColourPicker } from "../../colour-picker"
import { gradientFrom, sameGradient } from "../../gradient"
import { menuOpen } from "./menu"

// Background

const twoStops = (
  type: SlideGradient["type"],
  angle: number,
  from: string,
  to: string,
): SlideGradient => ({
  type,
  angle,
  stops: [
    { color: from, position: 0 },
    { color: to, position: 100 },
  ],
})

/** Gradients in the editor's terms: the angle turns from the top, as in CSS. */
const GRADIENTS: { name: string; gradient: SlideGradient }[] = [
  { name: "Midnight", gradient: twoStops("radial", 0, "#1a1a3e", "#0a0a1a") },
  { name: "Ember", gradient: twoStops("linear", 180, "#3a1c12", "#0d0806") },
  { name: "Deep sea", gradient: twoStops("linear", 160, "#0f3d3e", "#05121a") },
  { name: "Dawn", gradient: twoStops("linear", 180, "#f6efdf", "#e2c9a6") },
  { name: "Plum", gradient: twoStops("radial", 0, "#3b2257", "#0e0716") },
  { name: "Slate", gradient: twoStops("linear", 180, "#2b3440", "#0c0f13") },
]

/** Use a video as the background. Like a new photo, it starts centred. */
function setVideo(path: string) {
  edit((t) => ({
    ...t,
    background: {
      ...t.background,
      type: "video",
      focus: null,
      video: { path, fit: "cover", loop: true, mute: true },
    },
  }))
}

export function BackgroundDrawer() {
  const bg = useBroadcastStore((s) => s.draftTheme?.background)
  const uploads = useThemeUi((s) => s.uploads)
  const word = useBroadcastStore((s) => pictureWord(s.draftTheme))
  const brandColours = useBrandStore((s) => s.colours)
  const [adding, setAdding] = useState(false)
  if (!bg) return null
  const picture = bg.type === "image" || bg.type === "video"
  const gradient = bg.type === "gradient" && bg.gradient ? editorGradient(bg.gradient) : null
  // The photo already on the theme counts as an upload, so it can be put back.
  const photos = [
    ...(bg.image?.url ? [{ kind: "image" as const, src: bg.image.url }] : []),
    ...(bg.video?.path ? [{ kind: "video" as const, src: bg.video.path }] : []),
    ...uploads,
  ].filter((u, i, all) => all.findIndex((x) => x.src === u.src) === i)
  const colours = [...brandColours, ...DEFAULT_SWATCHES.slice(0, 18)].filter(
    (c, i, all) => all.indexOf(c) === i,
  )
  return (
    <>
      <Section title="Your photos and videos">
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              const src = await pickPhoto()
              if (src) setPhoto(src)
            }}
          >
            <UploadIcon />
            Photo
          </Button>
          <Button
            variant="outline"
            disabled={adding}
            onClick={async () => {
              setAdding(true)
              const path = await pickVideo().finally(() => setAdding(false))
              if (path) setVideo(path)
            }}
          >
            <FilmIcon />
            {adding ? "Adding…" : "Video"}
          </Button>
        </div>
        {photos.length > 0 && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {photos.map((u) => {
              const on =
                (u.kind === "image" && bg.type === "image" && bg.image?.url === u.src) ||
                (u.kind === "video" && bg.type === "video" && bg.video?.path === u.src)
              const name = u.kind === "video" ? (u.src.split(/[\\/]/).pop() ?? "Video") : "Photo"
              return (
                <button
                  key={u.src.slice(0, 64) + u.src.length}
                  type="button"
                  aria-pressed={on}
                  aria-label={u.kind === "video" ? `Video ${name}` : "Uploaded photo"}
                  onClick={() => (u.kind === "image" ? setPhoto(u.src) : setVideo(u.src))}
                  className={cn(
                    "flex aspect-video items-center justify-center overflow-hidden rounded-sm bg-control outline-none hover:ring-1 hover:ring-text-3 focus-visible:shadow-focus",
                    on && "ring-2 ring-chalk hover:ring-2 hover:ring-chalk",
                  )}
                >
                  {u.kind === "image" ? (
                    <img src={u.src} alt="" className="size-full object-cover" />
                  ) : (
                    <span className="flex flex-col items-center gap-1 px-2 text-compact text-text-2">
                      <FilmIcon className="size-5" aria-hidden />
                      <span className="max-w-full truncate">{name}</span>
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {picture && (
          <Button
            variant="secondary"
            className="mt-3 w-full"
            onClick={() => themeUi.set({ sel: "background", panel: "adjust" })}
          >
            <SlidersHorizontalIcon />
            Adjust {word}
          </Button>
        )}
      </Section>
      <Section title="Colours">
        <div className="grid grid-cols-6 gap-2">
          {colours.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              aria-pressed={bg.type === "solid" && bg.color.toLowerCase() === c}
              onClick={() => setBackground({ type: "solid", color: c })}
              className={cn(
                "size-9 rounded-full border border-control-line outline-none focus-visible:shadow-focus",
                bg.type === "solid" &&
                  bg.color.toLowerCase() === c &&
                  "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
              )}
              style={{ background: c }}
            />
          ))}
          <StudioPopover
            label="More colours"
            className="w-80"
            onOpenChange={menuOpen}
            trigger={
              <Button
                type="button"
                aria-label="More colours"
                variant="outline"
                size="icon"
                className="size-9 border-field-edge"
              >
                <PlusIcon className="size-4" />
              </Button>
            }
          >
            <ColourPicker
              value={bg.type === "solid" ? bg.color : "#000000"}
              onChange={colourEdit((color) => setBackground({ type: "solid", color }, false))}
              documentColours={themeColours(draft())}
            />
          </StudioPopover>
        </div>
      </Section>
      <Section
        title="Gradients"
        action={
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              if (!gradient) setBackgroundGradient(gradientFrom(bg.color))
              themeUi.set({ sel: "background", panel: "colour" })
            }}
          >
            {gradient ? <SlidersHorizontalIcon /> : <PlusIcon />}
            {gradient ? "Edit" : "Make your own"}
          </Button>
        }
      >
        <div className="grid grid-cols-3 gap-2">
          {GRADIENTS.map((g) => {
            // Before the editor, presets were saved with the angle as written here.
            const on =
              !!gradient &&
              (sameGradient(gradient, g.gradient) || sameGradient(bg.gradient!, g.gradient))
            return (
              <button
                key={g.name}
                type="button"
                aria-label={`Gradient ${g.name}`}
                aria-pressed={on}
                onClick={() => setBackgroundGradient(g.gradient)}
                className={cn(
                  "flex aspect-video items-end rounded-sm border border-control-line p-1.5 outline-none focus-visible:shadow-focus",
                  on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
                )}
                style={{ background: themeGradientCss(g.gradient) }}
              >
                <span className="rounded-chip bg-ink/70 px-1.5 text-compact text-text">
                  {g.name}
                </span>
              </button>
            )
          })}
        </div>
      </Section>
      <Section title="Over the camera">
        <Button
          variant="outline"
          aria-pressed={bg.type === "transparent"}
          className={cn("w-full", bg.type === "transparent" && "ring-2 ring-chalk")}
          onClick={() => setBackground({ type: "transparent" })}
        >
          No background
        </Button>
        <Helper>Leaves the screen see-through so the words sit over the camera.</Helper>
      </Section>
    </>
  )
}
