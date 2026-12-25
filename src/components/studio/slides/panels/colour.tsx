import { useState } from "react"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Presentation, SlideGradient, SlideElement } from "@/types/presentation"
import { Chip, Helper } from "../../shell"
import { ColourPicker, type ColourStep } from "../../colour-picker"
import { documentColours } from "../../colour"
import { GradientEditor } from "../../gradient-editor"
import { gradientFrom, withStops } from "../../gradient"
import { liveText, patchSelected } from "../actions"
import { useActiveSlide, useOneStep, useSelected } from "../hooks"
import { useStudioUi } from "../studio-ui"
import { ps } from "../toolbars/panels-behind"

function deckColours(d: Presentation | null): string[] {
  if (!d) return []
  const out: (string | undefined)[] = []
  const walk = (els: SlideElement[]) => {
    for (const e of els) {
      if (e.type === "text") {
        out.push(e.color)
        for (const p of e.paragraphs ?? []) for (const r of p.runs) out.push(r.color)
      } else if (e.type === "shape") out.push(e.fill, e.stroke)
    }
  }
  out.push(d.master.background.color)
  walk(d.master.elements)
  for (const s of d.slides) {
    out.push(s.background.type === "solid" ? s.background.color : undefined)
    walk(s.elements)
  }
  return documentColours(out)
}

export function ColourPanel() {
  const target = useStudioUi((s) => s.colourTarget)
  const sel = useSelected()
  const masterBg = usePresentationStore((s) => s.draft?.master.background)
  const slide = useActiveSlide()
  const masterMode = usePresentationStore((s) => s.masterMode)
  // While a box is open the picker starts on the typed selection's colour,
  // as the toolbar's dot shows it.
  const typed = useStudioUi((s) => (s.editingTextId ? s.inline?.color : null))
  // A background stays the same thing to edit whatever is selected on it.
  const scope = [
    masterMode ? "master" : slide?.id,
    target,
    ...(target === "background" ? [] : sel.map((e) => e.id)),
  ].join(" ")
  const step = useOneStep(scope)
  const [docColours] = useState(() => deckColours(usePresentationStore.getState().draft))

  const bg = masterMode ? masterBg : slide?.background
  const first = sel[0]
  let value = "#ffffff"
  if (target === "background") value = bg?.color ?? "#000000"
  else if (target === "text" && first?.type === "text") value = typed || first.color
  else if (target === "fill" && first?.type === "shape") value = first.fill
  else if (target === "stroke" && first?.type === "shape") value = first.stroke
  else return <Helper>Pick an item that has this colour first.</Helper>

  const saved: SlideGradient | null =
    target === "background"
      ? bg?.type === "gradient" && bg.gradient
        ? bg.gradient
        : null
      : target === "fill" && first?.type === "shape" && first.fillType === "gradient"
        ? (first.fillGradient ?? null)
        : null
  const gradient = saved && withStops(saved, value)
  const canGradient = target === "background" || target === "fill"

  const setGradient = (g: SlideGradient, final: ColourStep) => {
    const history = step(final)
    if (history === null) return
    if (target === "background") {
      if (bg)
        ps().setSlideBackground(
          { ...bg, type: "gradient", gradient: g, color: g.stops[0]!.color },
          history,
        )
      return
    }
    patchSelected(
      (e) =>
        e.type === "shape"
          ? { fillType: "gradient", fillGradient: g, fill: g.stops[0]!.color }
          : null,
      history,
    )
  }

  const onChange = (hex: string, final: ColourStep) => {
    if (target === "background") {
      if (!bg) return
      const history = step(final)
      if (history !== null) ps().setSlideBackground({ ...bg, type: "solid", color: hex }, history)
      return
    }
    if (target === "text" && liveText.current) {
      // Typed selections change on release, so a drag doesn't nest spans.
      if (final === "start" || final === "move") return
      if (liveText.current.style("color", hex)) return
      // The drag wrote nothing live, so its end is a change on its own.
      final = "once"
    }
    const history = step(final)
    if (history === null) return
    patchSelected((e) => {
      if (target === "text") return e.type === "text" ? { color: hex } : null
      if (e.type !== "shape") return null
      return target === "fill" ? { fill: hex, fillType: "solid" } : { stroke: hex }
    }, history)
  }

  return (
    <>
      {canGradient && (
        <div className="mb-2 flex gap-2">
          <Chip
            on={!gradient}
            onClick={() => {
              if (gradient) onChange(gradient.stops[0]!.color, "once")
            }}
          >
            Solid
          </Chip>
          <Chip
            on={!!gradient}
            onClick={() => {
              if (!gradient) setGradient(gradientFrom(value), "once")
            }}
          >
            Gradient
          </Chip>
        </div>
      )}
      {/* A new scope gets new editors, so a drag held on the last one stops there. */}
      {gradient ? (
        <GradientEditor
          key={scope}
          value={gradient}
          onChange={setGradient}
          documentColours={docColours}
        />
      ) : (
        <ColourPicker key={scope} value={value} onChange={onChange} documentColours={docColours} />
      )}
    </>
  )
}
