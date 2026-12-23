/** The theme designer. It reuses the editor's draft and master mode. */
import type { PresentationTheme } from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { BUILTIN_SUMMARY_THEMES } from "@/lib/builtin-presentation-themes"
import { copyThemeName, SUMMARY_NEW_FROM } from "@/lib/summary-theme"
import { defaultMaster, blankSlide, uid } from "./new-parts"
import type { DesignerState, Part } from "./state"

export const themeDesigner: Part<DesignerState> = (set, get) => ({
  themeEditingId: null,
  themeDraftName: "",
  themeDraftKind: "presentation",
  openThemeDesigner: (themeId, kind) => {
    const theme = themeId ? get().themes.find((t) => t.id === themeId) : undefined
    const themeKind = theme ? (theme.kind ?? "presentation") : (kind ?? "presentation")
    const fresh =
      themeKind === "summary"
        ? structuredClone(
            (
              BUILTIN_SUMMARY_THEMES.find((t) => t.id === SUMMARY_NEW_FROM) ??
              BUILTIN_SUMMARY_THEMES[0]!
            ).master,
          )
        : defaultMaster()
    const master = theme ? structuredClone(theme.master) : fresh
    const sample = blankSlide(master)
    const now = Date.now()
    set({
      // Reuse the editor's draft and master mode, so the Slides parts edit
      // `draft.master` directly. isEditorOpen stays false, so the deck Studio
      // stays closed and the presentation theme Studio shows this draft.
      draft: {
        id: uid(),
        title: "Theme",
        size: { w: SLIDE_W, h: SLIDE_H },
        master,
        slides: [sample],
        createdAt: now,
        updatedAt: now,
      },
      activeSlideId: sample.id,
      masterMode: true,
      selectedIds: [],
      past: [],
      future: [],
      themeEditingId: theme?.id ?? "new",
      // A built-in is never edited in place, so a summary look opens as its own copy.
      themeDraftName: theme
        ? theme.builtin && themeKind === "summary"
          ? copyThemeName(theme.name, get().themes)
          : theme.name
        : themeKind === "summary"
          ? "New summary theme"
          : "New theme",
      themeDraftKind: themeKind,
    })
  },
  closeThemeDesigner: () =>
    set({
      draft: null,
      activeSlideId: null,
      masterMode: false,
      selectedIds: [],
      past: [],
      future: [],
      themeEditingId: null,
    }),
  saveThemeDesigner: () => {
    const { draft, themeEditingId, themeDraftName, themes, themeDraftKind } = get()
    if (!draft) return
    const now = Date.now()
    const master = structuredClone(draft.master)
    const existing = themes.find((t) => t.id === themeEditingId)
    if (!existing || existing.builtin) {
      // A new theme or an edited built-in saves as a new custom theme.
      const kind = existing?.kind ?? themeDraftKind
      const theme: PresentationTheme = {
        id: uid(),
        name: themeDraftName.trim() || "Untitled theme",
        ...(kind === "summary" && { kind }),
        builtin: false,
        pinned: false,
        createdAt: now,
        updatedAt: now,
        master,
      }
      set((s) => ({ themes: [...s.themes, theme], themeEditingId: theme.id }))
    } else {
      set((s) => ({
        themes: s.themes.map((t) =>
          t.id === themeEditingId
            ? { ...t, name: themeDraftName.trim() || t.name, master, updatedAt: now }
            : t,
        ),
      }))
    }
  },
  setThemeDraftName: (themeDraftName) => set({ themeDraftName }),
})
