/** The deck themes, Hark's own and the ones made here. Saved. */
import type { PresentationTheme } from "@/types"
import { sameValue } from "@/lib/same-value"
import { ALL_BUILTIN_THEMES, BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
import { reflowSlideElements } from "@/lib/screen-geometry"
import { uid, DEFAULT_SIZE } from "./new-parts"
import type { ThemesState, Part } from "./state"

export const themeLibrary: Part<ThemesState> = (set, get) => ({
  themes: [...ALL_BUILTIN_THEMES],
  activeThemeId: null,
  applyTheme: (id) => {
    const { themes, draft } = get()
    const theme = themes.find((t) => t.id === id)
    if (!theme || !draft) return
    get().snapshot()
    const master = structuredClone(theme.master)
    master.elements = reflowSlideElements(master.elements, DEFAULT_SIZE, draft.size)
    // Slides still on the old master background follow the theme. Slides with
    // their own background keep it.
    const old = draft.master.background
    const slides = draft.slides.map((s) =>
      sameValue(s.background, old) ? { ...s, background: structuredClone(master.background) } : s,
    )
    set({ draft: { ...draft, master, slides }, activeThemeId: id })
  },
  saveMasterAsTheme: (name) => {
    const { draft, themes } = get()
    if (!draft) return
    const now = Date.now()
    const master = structuredClone(draft.master)
    master.elements = reflowSlideElements(master.elements, draft.size, DEFAULT_SIZE)
    const theme: PresentationTheme = {
      id: uid(),
      name: name.trim() || "Untitled theme",
      builtin: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      master,
    }
    set({ themes: [...themes, theme], activeThemeId: theme.id })
  },
  overwriteTheme: (id) => {
    const { draft, themes } = get()
    if (!draft) return
    const theme = themes.find((t) => t.id === id)
    if (!theme || theme.builtin) return // built-ins can't be overwritten
    const master = structuredClone(draft.master)
    master.elements = reflowSlideElements(master.elements, draft.size, DEFAULT_SIZE)
    set({
      themes: themes.map((t) => (t.id === id ? { ...t, master, updatedAt: Date.now() } : t)),
    })
  },
  restoreTheme: (before, after) => {
    const { themes } = get()
    // Saving can swap a theme for a copy whose pictures are files, so the time
    // of the last change says if it is the same one.
    const now = themes.find((t) => t.id === after.id)
    if (now?.updatedAt !== after.updatedAt) return false
    set({ themes: themes.map((t) => (t === now ? before : t)) })
    return true
  },
  deleteTheme: (id) =>
    set((state) => {
      const gone = state.themes.find((t) => t.id === id && !t.builtin)
      if (!gone || state.inUseThemeIds.includes(id)) return state
      return {
        themes: state.themes.filter((t) => t.id !== id),
        // A deleted default goes back to the first built-in, so new decks still get a master.
        defaultPresentationThemeId:
          state.defaultPresentationThemeId === id
            ? BUILTIN_PRESENTATION_THEMES[0]!.id
            : state.defaultPresentationThemeId,
      }
    }),
  inUseThemeIds: [],
  setInUseThemeIds: (inUseThemeIds) =>
    set((s) => (sameValue(s.inUseThemeIds, inUseThemeIds) ? s : { inUseThemeIds })),
  // Blank (Black) is the default theme. New decks and the theme designer open
  // to it instead of a styled preset.
  defaultPresentationThemeId: "builtin-pres-black",
  setDefaultPresentationTheme: (id) => set({ defaultPresentationThemeId: id }),
})
