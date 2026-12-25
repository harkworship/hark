/**
 * What the presentation theme Studio does that a deck Studio does not: open a
 * theme, tell saved from unsaved, save to disk, and move to another kind of
 * theme. The Slides parts it shares edit the scratch draft the store keeps.
 */
import { create } from "zustand"
import { useBroadcastStore } from "@/stores"
import { summaryDeck } from "@/engine/summary-deck"
import { flushPresentationThemes, usePresentationStore } from "@/stores/presentation-store"
import type { SlideMaster } from "@/types/presentation"
import { sameValue } from "@/lib/same-value"
import { presentationThemes, resolvedSummaryId } from "@/lib/summary-theme"
import { useSettingsStore } from "@/stores/settings-store"
import { refocusIfLost } from "../slides/actions"
import { studioUi } from "../slides/studio-ui"
import { releasePhotos } from "../theme/actions"
import type { DesignerTab } from "../theme-kind"
import { createSave } from "../theme-session"

const ps = () => usePresentationStore.getState()
const bs = () => useBroadcastStore.getState()

interface PresThemeUi {
  /**
   * The master as it was opened or last saved. The draft is unsaved when it
   * differs in value. Null for a new theme, which has never been saved.
   */
  savedMaster: SlideMaster | null
  savedName: string
  saving: "saving" | "failed" | null
  /** The leave question, and what to do once it is answered. */
  confirm: "leave" | null
  afterLeave: (() => void) | null
  /** The id of the theme the delete question is about. */
  deleting: string | null
}

const initial: PresThemeUi = {
  savedMaster: null,
  savedName: "",
  saving: null,
  confirm: null,
  afterLeave: null,
  deleting: null,
}

export const usePresThemeUi = create<PresThemeUi>(() => ({ ...initial }))
export const presThemeUi = {
  set: (patch: Partial<PresThemeUi>) => usePresThemeUi.setState(patch),
  get: () => usePresThemeUi.getState(),
}

/** Back to a clean Studio view. The clipboard stays, so copy works across studios. */
export function resetView(): void {
  studioUi.reset()
  studioUi.set({ tab: "themes" })
}

/** Open a saved theme, or a new one, and start its history again. */
export function openTheme(id?: string, kind?: "presentation" | "summary"): void {
  ps().openThemeDesigner(id, kind)
  const s = ps()
  // A new theme isn't on disk yet, so it counts as unsaved before its first change.
  const isKept = s.themes.some((t) => t.id === s.themeEditingId)
  presThemeUi.set({
    ...initial,
    savedMaster: isKept ? (s.draft?.master ?? null) : null,
    savedName: s.themeDraftName,
  })
  resetView()
}

/** Open the theme a kind starts from: the default one, or the summary theme Settings picks. */
function openDefault(kind: "presentation" | "summary"): void {
  const s = ps()
  if (kind === "summary") {
    const id = resolvedSummaryId(s.themes, useSettingsStore.getState().summaryThemeId)
    openTheme(id ?? undefined, kind)
    return
  }
  const id = s.defaultPresentationThemeId
  openTheme(
    s.themes.some((t) => t.id === id) ? (id ?? undefined) : presentationThemes(s.themes)[0]?.id,
  )
}

/** The theme Studio's first open, unless a draft is already open. */
export function openFirstTheme(kind: "presentation" | "summary" = "presentation"): void {
  if (ps().themeEditingId === null) openDefault(kind)
}

/** Unsaved when the master or the name is not what was opened or last saved, by value. */
export function isDirty(): boolean {
  const s = ps()
  const ui = presThemeUi.get()
  return themeIsDirty(s.draft?.master, s.themeDraftName, ui.savedMaster, ui.savedName)
}

/** The same test for a selector, which has the state and the saved copy in hand. */
export function themeIsDirty(
  master: SlideMaster | undefined,
  name: string,
  savedMaster: SlideMaster | null,
  savedName: string,
): boolean {
  if (!master) return false
  return !sameValue(master, savedMaster) || name !== savedName
}

/** Run `go` now, or once the leave question is answered when there are unsaved changes. */
export function askToLeave(go: () => void): void {
  if (isDirty()) presThemeUi.set({ confirm: "leave", afterLeave: go })
  else go()
}

/**
 * Save the draft as a theme and wait for the disk. A built-in or new theme
 * saves as a copy of your own, and the copy is the theme open from then on,
 * so a later save, undo or redo never makes a second one. The draft counts as
 * saved only once presentation-themes.json is written. When the write fails,
 * the changes stay unsaved and the top bar says so.
 */
export const save = createSave({
  ready: () => !!ps().draft,
  isDirty,
  write: () => write(),
})

async function write(): Promise<boolean> {
  const { draft, themeDraftName, themes, themeEditingId: editingBefore } = ps()
  const master = draft?.master ?? null
  ps().saveThemeDesigner()
  const assigned = ps().themeEditingId
  const before = themes.find((t) => t.id === assigned)
  presThemeUi.set({ saving: "saving" })
  const ok = await flushPresentationThemes()
  if (!ok) {
    // The store took the save before the disk did. Put the themes back, so
    // Don't save is true and a later save starts from here.
    // Only this save's entry goes back, so a delete or New theme made while the
    // write was out stays.
    const open = ps().themeEditingId === assigned
    usePresentationStore.setState((s) => ({
      themes: before
        ? s.themes.map((t) => (t.id === assigned ? before : t))
        : s.themes.filter((t) => t.id !== assigned),
      ...(open && { themeEditingId: editingBefore }),
    }))
    // flushPresentationThemes has said in the island that the write failed. A
    // theme opened while the write was out has its own saved state.
    presThemeUi.set({ saving: open ? "failed" : null })
    return false
  }
  // A theme opened while the write was out has its own saved state.
  if (ps().themeEditingId !== assigned) {
    presThemeUi.set({ saving: null })
    return true
  }
  presThemeUi.set({ saving: null, savedMaster: master, savedName: themeDraftName })
  const from = themes.find((t) => t.id === editingBefore)
  if (from?.builtin && from.kind === "summary") summaryDeck.themeCopied(from.id, assigned!)
  return true
}

/**
 * Delete one of your themes. The open theme goes too: the default opens in
 * its place, since there is nothing left to save the draft into.
 */
export function deleteTheme(id: string): void {
  presThemeUi.set({ deleting: null })
  const wasOpen = ps().themeEditingId === id
  const kind = ps().themeDraftKind
  ps().deleteTheme(id)
  if (wasOpen) openDefault(kind)
  // The bin that was pressed went with the theme.
  refocusIfLost()
}

/** Drop the scratch draft and everything the Studio kept for it. */
function dropDraft(): void {
  ps().closeThemeDesigner()
  presThemeUi.set({ ...initial })
  studioUi.reset()
}

/** Close the Studio. Callers ask first when there are unsaved changes. */
export function leave(): void {
  dropDraft()
  bs().setDesignerOpen(false)
  // It may have been open on a Scripture or Song theme before this one.
  releasePhotos()
}

/**
 * Move to another kind of theme. Scripture and Song open their default theme
 * in their own Studio. Unsaved changes are dropped, so callers ask first.
 */
export function switchKind(to: DesignerTab): void {
  dropDraft()
  if (to === "presentation" || to === "summary") {
    bs().setDesignerTab(to)
    return
  }
  const s = bs()
  const id = to === "song" ? s.songThemeId : s.scriptureThemeId
  const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
  if (theme) s.startEditing(theme.id)
  s.setDesignerTab(to)
  // An unsaved draft may have been on the output. Put the saved theme back.
  void bs().syncProgramToOutput()
}
