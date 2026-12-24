import { useMemo } from "react"
import { PlusIcon } from "lucide-react"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideMaster } from "@/types/presentation"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Helper, Tip } from "../../shell"
import { TEMPLATES, buildTemplate, templateSlide, type SlideTemplate } from "../templates"
import { focusCanvas } from "../actions"
import { previewTemplate } from "../template-preview"
import { useStudioUi } from "../studio-ui"
import { ps } from "../toolbars/panels-behind"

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
    focusCanvas()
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
        <ScaledSlideView
          slide={preview}
          videos="still"
          className={cn("size-full", SKIP_OUT_OF_VIEW)}
        />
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

export function TemplatesTab() {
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
