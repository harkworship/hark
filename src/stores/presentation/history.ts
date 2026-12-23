/** Undo and redo in the open deck. */
import type { Presentation, PresentationTheme } from "@/types"
import type { HistoryState, Part } from "./state"

const HISTORY_LIMIT = 50

/** The slide that was open when each history entry was taken. */
const activeAt = new WeakMap<Presentation, string | null>()

/** The deck theme that was applied when each history entry was taken. */
const themeAt = new WeakMap<Presentation, string | null>()

/**
 * The slide to open after Undo or Redo moves from `from` to `to`. The slide
 * that was open when `to` was taken comes first, then the one open now. If
 * neither is in the deck any more, the slide at the same place opens.
 */
function restoredActive(from: Presentation, to: Presentation, current: string | null) {
  const has = (id: string | null | undefined): id is string =>
    !!id && to.slides.some((s) => s.id === id)
  const remembered = activeAt.get(to)
  if (has(remembered)) return remembered
  if (has(current)) return current
  const at = Math.max(
    0,
    from.slides.findIndex((s) => s.id === current),
  )
  return to.slides[Math.min(at, to.slides.length - 1)]?.id ?? null
}

/** The applied theme to show after Undo or Redo lands on `to`, if it still exists. */
function restoredTheme(to: Presentation, themes: readonly PresentationTheme[]): string | null {
  const id = themeAt.get(to) ?? null
  return id && themes.some((t) => t.id === id) ? id : null
}

export const history: Part<HistoryState> = (set, get) => ({
  past: [],
  future: [],
  snapshot: () => {
    const { draft, past, activeSlideId } = get()
    if (!draft) return
    // Every writer builds a new draft, so the reference is a safe snapshot.
    activeAt.set(draft, activeSlideId)
    themeAt.set(draft, get().activeThemeId)
    set({ past: [...past, draft].slice(-HISTORY_LIMIT), future: [] })
  },
  undo: () => {
    const { past, future, draft, activeSlideId } = get()
    if (past.length === 0 || !draft) return
    const prev = past[past.length - 1]!
    activeAt.set(draft, activeSlideId)
    themeAt.set(draft, get().activeThemeId)
    set({
      activeThemeId: restoredTheme(prev, get().themes),
      // The title has no history, so undo keeps the current one.
      draft: { ...prev, title: draft.title },
      past: past.slice(0, -1),
      future: [draft, ...future].slice(0, HISTORY_LIMIT),
      activeSlideId: restoredActive(draft, prev, activeSlideId),
      selectedIds: [],
    })
  },
  redo: () => {
    const { past, future, draft, activeSlideId } = get()
    if (future.length === 0 || !draft) return
    const next = future[0]!
    activeAt.set(draft, activeSlideId)
    themeAt.set(draft, get().activeThemeId)
    set({
      activeThemeId: restoredTheme(next, get().themes),
      draft: { ...next, title: draft.title },
      future: future.slice(1),
      past: [...past, draft].slice(-HISTORY_LIMIT),
      activeSlideId: restoredActive(draft, next, activeSlideId),
      selectedIds: [],
    })
  },
})
