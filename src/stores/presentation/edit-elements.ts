/** Changing the elements of the slide or master being edited. */
import type { Presentation, SlideElement } from "@/types"
import { flattenParagraphs, stripRunProp, RUN_STYLE_KEYS, type RunStyleKey } from "@/lib/rich-text"
import { fitShapePath } from "@/lib/shape-path"
import type { PresentationState } from "./state"

/** The elements being edited, either the master's or the active slide's. */
export function editableElements(s: PresentationState): SlideElement[] {
  if (!s.draft) return []
  if (s.masterMode) return s.draft.master.elements
  return s.draft.slides.find((x) => x.id === s.activeSlideId)?.elements ?? []
}

/** Apply an element-list transform to the master or the active slide. */
export function withEditableElements(
  draft: Presentation,
  masterMode: boolean,
  activeSlideId: string | null,
  change: (els: SlideElement[]) => SlideElement[],
): Presentation {
  // Every Studio edit comes through here, so this is where a resized path shape
  // gets its outline redrawn.
  const fn = (els: SlideElement[]) => {
    const next = change(els)
    if (!next.some((e) => e.type === "shape" && e.shape === "path")) return next
    const was = new Map(els.map((e) => [e.id, e]))
    return next.map((e) => {
      const prev = was.get(e.id)
      return prev ? fitShapePath(prev, e) : e
    })
  }
  if (masterMode) {
    return { ...draft, master: { ...draft.master, elements: fn(draft.master.elements) } }
  }
  return {
    ...draft,
    slides: draft.slides.map((s) =>
      s.id === activeSlideId ? { ...s, elements: fn(s.elements) } : s,
    ),
  }
}

/**
 * Merge a patch into an element and keep a text element's flat `text` and rich
 * `paragraphs` in sync. Setting `paragraphs` refreshes `text` from the runs. A
 * plain `text` edit with no `paragraphs` in the patch drops any rich content,
 * because the simple editor flattens styling. The rich editor edits
 * `paragraphs` directly so styling survives.
 */
export function applyElementPatch(el: SlideElement, patch: Partial<SlideElement>): SlideElement {
  const next = { ...el, ...patch } as SlideElement
  if (next.type === "text") {
    if ("paragraphs" in patch && next.paragraphs && next.paragraphs.length > 0) {
      next.text = flattenParagraphs(next.paragraphs)
    } else if ("text" in patch && !("paragraphs" in patch)) {
      next.paragraphs = undefined
    } else if (next.paragraphs && next.paragraphs.length > 0) {
      // A box-level text-style change (e.g. inspector "Color") should restyle the
      // whole box, so clear that property's per-run overrides and let the default win.
      const touched = RUN_STYLE_KEYS.filter((k) => k in patch) as RunStyleKey[]
      let paras = next.paragraphs
      for (const key of touched) paras = stripRunProp(paras, key)
      next.paragraphs = paras
    }
  }
  return next
}
