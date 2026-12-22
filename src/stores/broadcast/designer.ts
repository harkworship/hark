/** The theme designer and its draft. */
import { programFrame, pushToOutput } from "./output"
import { isOnAir } from "./on-air"
import type { BroadcastState, Part, DesignerState } from "./state"

/** The theme the current program kind shows is the one being edited, so edits reach the room. */
function editsGoLive(
  state: Pick<
    BroadcastState,
    "draftTheme" | "editingThemeId" | "programKind" | "songThemeId" | "scriptureThemeId"
  >,
): boolean {
  if (!state.draftTheme) return false
  const liveThemeId = state.programKind === "song" ? state.songThemeId : state.scriptureThemeId
  return state.editingThemeId === liveThemeId
}

/** True while unsaved edits to a theme show on the room screen as they are made. */
export function isEditingOnScreen(s: BroadcastState): boolean {
  return editsGoLive(s) && isOnAir(s)
}

function emitDraftToBroadcast(state: BroadcastState): void {
  if (!state.draftTheme) return
  // When editing the theme the current program kind uses, push the draft so
  // edits show live on the output window. The content and so the frame key are
  // unchanged, so the look updates without re-animating. A new transition takes
  // effect on the next content change.
  if (editsGoLive(state)) void pushToOutput(programFrame(state, state.draftTheme), undefined)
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
      if (wasLive) get().syncProgramToOutput()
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
    const theme = get().themes.find((t) => t.id === themeId)
    if (!theme) return
    set({
      editingThemeId: themeId,
      draftTheme: { ...theme, updatedAt: Date.now() },
    })
  },
  updateDraft: (updates) => {
    set((s) => ({
      draftTheme: s.draftTheme ? { ...s.draftTheme, ...updates, updatedAt: Date.now() } : null,
    }))
    emitDraftToBroadcast(get())
  },
  replaceDraft: (theme) => {
    if (!get().draftTheme) return
    set({ draftTheme: theme })
    emitDraftToBroadcast(get())
  },
  saveDraft: () => {
    const { draftTheme } = get()
    if (!draftTheme) return
    // If editing a builtin, save as a new custom theme. A name the operator
    // typed is kept. The builtin's own name gets "(Custom)" so the two differ.
    if (draftTheme.builtin) {
      const original = get().themes.find((t) => t.id === draftTheme.id)
      const renamed = !!original && original.name !== draftTheme.name
      const customTheme = {
        ...draftTheme,
        id: crypto.randomUUID(),
        name: renamed ? draftTheme.name : `${draftTheme.name} (Custom)`,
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
