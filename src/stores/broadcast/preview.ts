/** What the operator is lining up. The room never sees it. */
import type { Part, PreviewState } from "./state"

export const preview: Part<PreviewState> = (set, get) => ({
  preview: null,
  previewMedia: null,
  previewSlide: null,
  previewKind: null,
  previewRev: 0,
  setPreview: (preview, media = null, slide = null, kind = null) =>
    set((s) => ({
      preview,
      previewMedia: media,
      previewSlide: slide,
      previewKind: kind,
      previewRev: s.previewRev + 1,
    })),
  setPreviewMedia: (patch) => {
    const current = get().previewMedia
    if (!current) return
    set({ previewMedia: { ...current, ...patch } })
  },
})
