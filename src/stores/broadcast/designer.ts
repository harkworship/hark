/** The theme designer and its draft. */
import { copyThemeName } from "@/lib/summary-theme"
import { editsGoLive, programThemeId } from "./output"
import { feedCarries } from "./on-air"
import type { BroadcastState, Part, DesignerState } from "./state"

/**
 * True while the room screen draws something in this theme. Only words and a
 * countdown are drawn in a theme. A clip or a slide is not.
 */
export function isThemeOnScreen(s: BroadcastState, id: string | null): boolean {
  return id === programThemeId(s) && (feedCarries(s) || s.programCountdown !== null)
}

/** True while unsaved edits to a theme show on the room screen as they are made. */
export function isEditingOnScreen(s: BroadcastState): boolean {
  return editsGoLive(s) && isThemeOnScreen(s, s.editingThemeId)
}

/**
 * When the theme On screen uses is being edited, show the edit in the room.
 * The content and so the frame key are unchanged, so the look updates without
 * re-animating. A new transition takes effect on the next content change.
 */
function showEdit(state: BroadcastState): void {
  if (editsGoLive(state)) void state.syncProgramToOutput()
}

/**
 * After the theme being edited is saved or left for another, put the room in
 * the look the On screen monitor shows. `was` is the state before. It matters
 * only when the room had the edits.
 */
function settleRoom(was: BroadcastState, now: BroadcastState): void {
  if (editsGoLive(was)) void now.syncProgramToOutput()
}

export const designer: Part<DesignerState> = (set, get) => ({
  designerTab: "scripture",
  setDesignerTab: (designerTab) => set({ designerTab }),
  isDesignerOpen: false,
  editingThemeId: null,
  draftTheme: null,
  setDesignerOpen: (isDesignerOpen) => {
    if (!isDesignerOpen) {
      const wasLive = !!get().draftTheme
      set({ isDesignerOpen, editingThemeId: null, draftTheme: null })
      // An unsaved draft may have been on the output. Put the saved theme back.
      if (wasLive) void get().syncProgramToOutput()
      return
    }
    set({ isDesignerOpen })
    // Open on the default theme for the tab, unless a theme is already being edited.
    const s = get()
    if (s.draftTheme) return
    const id = s.designerTab === "song" ? s.songThemeId : s.scriptureThemeId
    const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
    if (theme) get().startEditing(theme.id)
  },
  startEditing: (themeId) => {
    const was = get()
    const theme = was.themes.find((t) => t.id === themeId)
    if (!theme) return
    set({
      editingThemeId: themeId,
      draftTheme: { ...theme, updatedAt: Date.now() },
    })
    settleRoom(was, get())
  },
  updateDraft: (updates) => {
    set((s) => ({
      draftTheme: s.draftTheme ? { ...s.draftTheme, ...updates, updatedAt: Date.now() } : null,
    }))
    showEdit(get())
  },
  replaceDraft: (theme) => {
    if (!get().draftTheme) return
    set({ draftTheme: theme })
    showEdit(get())
  },
  saveDraft: () => {
    const was = get()
    const { draftTheme } = was
    if (!draftTheme) return
    // If editing a builtin, save as a new custom theme. A name the operator
    // typed is kept. The builtin's own name gets "copy" so the two differ.
    if (draftTheme.builtin) {
      const original = get().themes.find((t) => t.id === draftTheme.id)
      const renamed = !!original && original.name !== draftTheme.name
      const customTheme = {
        ...draftTheme,
        id: crypto.randomUUID(),
        name: renamed ? draftTheme.name : copyThemeName(draftTheme.name, get().themes),
        builtin: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const songTab = get().designerTab === "song"
      const builtinId = draftTheme.id
      set((s) => ({
        themes: [...s.themes, customTheme],
        // The copy takes over as the default for the tab being edited only when
        // the built-in it came from was that default. Otherwise the default and
        // the room stay as they were.
        ...(songTab
          ? s.songThemeId === builtinId && { songThemeId: customTheme.id }
          : s.scriptureThemeId === builtinId && { scriptureThemeId: customTheme.id }),
        editingThemeId: customTheme.id,
        draftTheme: customTheme,
      }))
      settleRoom(was, get())
    } else {
      get().saveTheme(draftTheme)
    }
  },
  discardDraft: () => {
    const { editingThemeId } = get()
    if (editingThemeId) {
      get().startEditing(editingThemeId)
    }
  },
})
