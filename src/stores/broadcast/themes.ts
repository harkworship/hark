/** The scripture and song themes, and which one each kind of content uses. Saved. */
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { Part, ThemesState } from "./state"

export const themeLibrary: Part<ThemesState> = (set, get) => ({
  themes: [...BUILTIN_THEMES],
  scriptureThemeId: BUILTIN_THEMES[0]!.id,
  songThemeId: BUILTIN_THEMES[0]!.id,
  saveTheme: (theme) =>
    set((s) => ({
      themes: s.themes.some((t) => t.id === theme.id)
        ? s.themes.map((t) => (t.id === theme.id ? theme : t))
        : [...s.themes, theme],
    })),
  deleteTheme: (id) => {
    const s = get()
    if (!s.themes.some((t) => t.id === id && !t.builtin)) return
    // A default that goes with the theme falls back to the first built-in.
    const fallback = BUILTIN_THEMES[0]!.id
    set({
      themes: s.themes.filter((t) => t.id !== id),
      ...(s.scriptureThemeId === id && { scriptureThemeId: fallback }),
      ...(s.songThemeId === id && { songThemeId: fallback }),
    })
    void get().syncProgramToOutput()
  },
  setDefaultTheme: (kind, id) => {
    set(kind === "song" ? { songThemeId: id } : { scriptureThemeId: id })
    // The default changed, so re-render whatever is live with the new look.
    void get().syncProgramToOutput()
  },
})
