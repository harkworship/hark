/** The two tabs that add something to the slide: shapes and text styles. */
import { usePresentationStore } from "@/stores/presentation-store"
import { editableElements } from "@/stores/presentation/edit-elements"
import { aside } from "@/stores/presentation/new-parts"
import { reflowSlideElements } from "@/lib/screen-geometry"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { Helper, Section } from "../../shell"
import { SummaryRolesSection } from "../../pres-theme/summary-roles"
import { focusCanvas } from "../actions"
import { clearOfText } from "../ops"
import { ELEMENTS, TEXT_STYLES, textStyleEl } from "../templates"
import { ps } from "../toolbars/panels-behind"

export function ElementsTab() {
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
                const [el] = reflowSlideElements([e.make(d)], { w: SLIDE_W, h: SLIDE_H }, size)
                ps().addElements([aside(el!, editableElements(ps()))])
                focusCanvas()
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

export function TextTab() {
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
            const there = [...master.elements, ...(slide?.elements ?? [])]
            addElements([clearOfText(textStyleEl(t, master, size, slide), there, size)])
            focusCanvas()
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
