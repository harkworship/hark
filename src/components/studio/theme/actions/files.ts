/** Opening, saving, making and deleting themes. */
import { refocusIfLost } from "../focus"
import { themeUi } from "../studio-ui"
import type { BroadcastTheme } from "@/types/broadcast"
import { createSave } from "../../theme-session"
import { saveBroadcastThemes } from "@/stores/broadcast-store"
import { useBroadcastStore } from "@/stores"
import { notify } from "@/engine/notify"
import { brandKit, isKitEmpty } from "@/stores/brand-store"
import { draft, bs, edit } from "./edit"
import { dropPicks, followPicks } from "./uploads"
import { leaveLook, unhoverLook } from "./trial"
import { stopPlay } from "./play"
import { withLogo } from "./layers"

// Saving

/** Unsaved when the draft is not the copy that was opened or last saved. */
export function isDirty(): boolean {
  const d = draft()
  return !!d && d !== themeUi.get().savedDraft
}

/** Run `go` now, or once the leave question is answered when there are unsaved changes. */
export function askToLeave(go: () => void): void {
  if (isDirty()) themeUi.set({ confirm: "leave", afterLeave: go })
  else go()
}

/**
 * Open a saved theme in the studio. Its defaults stay as they are. The
 * history starts again, since its steps belong to the theme left behind.
 */
export function openTheme(id: string): void {
  dropPicks()
  leaveLook()
  unhoverLook()
  stopPlay()
  bs().startEditing(id)
  themeUi.set({
    savedDraft: draft(),
    saving: null,
    past: [],
    future: [],
    sel: null,
    panel: null,
    compare: false,
    movePhoto: false,
    brandApplied: false,
  })
  // An unsaved draft may have been on the output. Put the saved theme back.
  void bs().syncProgramToOutput()
}

/** A free name for a new theme: "New theme", then "New theme 2" and on. */
function newThemeName(themes: readonly BroadcastTheme[]): string {
  const taken = new Set(themes.map((t) => t.name))
  let name = "New theme"
  for (let n = 2; taken.has(name); n++) name = `New theme ${n}`
  return name
}

/**
 * Save a copy of the look on show as a new theme of your own, and open it.
 * The copy takes the draft as it is now, unsaved changes and all.
 */
export function newTheme(): void {
  const look = draft()
  if (!look) return
  leaveLook()
  askToLeave(() => {
    const now = Date.now()
    const theme: BroadcastTheme = {
      ...look,
      id: crypto.randomUUID(),
      name: newThemeName(bs().themes),
      builtin: false,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    }
    bs().saveTheme(theme)
    openTheme(theme.id)
  })
}

/**
 * Delete one of your themes. A default it held goes back to the first
 * built-in theme. The theme open here can't be deleted, so it is never this one.
 */
export function deleteTheme(id: string): void {
  themeUi.set({ deleting: null })
  bs().deleteTheme(id)
  refocusIfLost()
}

/**
 * Save the draft through the store and write it to disk. A look on trial is
 * never saved. Like the Save button, it does nothing when there is nothing new
 * to save. The draft counts as saved only once the write lands. When the write
 * fails, the changes stay unsaved and the top bar says so.
 */
export const save = createSave({
  ready: () => !themeUi.get().trial && !!draft(),
  isDirty,
  write: () => write(),
})

async function write(): Promise<boolean> {
  const { themes, scriptureThemeId, songThemeId, editingThemeId, draftTheme: unsaved } = bs()
  bs().saveDraft()
  const saved = draft()
  // A built-in saves as a copy with a new id, so this is the id that was saved.
  const assigned = bs().editingThemeId
  const isCopy = assigned !== editingThemeId
  if (isCopy) followPicks(editingThemeId, assigned)
  const before = themes.find((t) => t.id === assigned)
  themeUi.set({ saving: "saving" })
  try {
    await saveBroadcastThemes()
  } catch (e) {
    // The store took the save before the disk did. Put back only what this
    // save changed, so a theme deleted or added while the write was out stays
    // that way. The draft goes back only if this theme is still the one open.
    const open = bs().editingThemeId === assigned
    useBroadcastStore.setState((s) => ({
      themes: before
        ? s.themes.map((t) => (t.id === assigned ? before : t))
        : s.themes.filter((t) => t.id !== assigned),
      scriptureThemeId:
        isCopy && s.scriptureThemeId === assigned ? scriptureThemeId : s.scriptureThemeId,
      songThemeId: isCopy && s.songThemeId === assigned ? songThemeId : s.songThemeId,
      ...(open && {
        editingThemeId,
        draftTheme:
          s.draftTheme === saved
            ? unsaved
            : s.draftTheme && unsaved
              ? { ...s.draftTheme, id: unsaved.id, builtin: unsaved.builtin }
              : s.draftTheme,
      }),
    }))
    // The room may be in the look that was never saved. Put it back in the one it uses.
    if (!open) void bs().syncProgramToOutput()
    if (isCopy) followPicks(assigned, editingThemeId)
    themeUi.set({ saving: open ? "failed" : null })
    notify.error("Theme not saved", {
      id: "theme-save",
      detail: `Hark could not write it to disk.${open ? " Your changes are still here." : ""} ${String(e)}`,
    })
    return false
  }
  // A theme opened while the write was out has its own saved state.
  if (bs().editingThemeId !== assigned) {
    themeUi.set({ saving: null })
    return true
  }
  themeUi.set({ saving: null, savedDraft: saved })
  return true
}

// Brand

/** Put the brand kit's fonts, first colour and logo on the theme as one step. */
export function applyBrandKit(): boolean {
  const kit = brandKit()
  if (isKitEmpty(kit) || !draft()) return false
  const changed = edit((t) => {
    const next: BroadcastTheme = {
      ...t,
      verseText: { ...t.verseText, fontFamily: kit.fonts.verse ?? t.verseText.fontFamily },
      reference: {
        ...t.reference,
        fontFamily: kit.fonts.reference ?? t.reference.fontFamily,
        color: kit.colours[0] ?? t.reference.color,
      },
      verseNumbers: { ...t.verseNumbers, color: kit.colours[0] ?? t.verseNumbers.color },
    }
    return kit.logo ? withLogo(next, kit.logo) : next
  })
  // Its Undo takes back the last step, so it is only offered when that step is the kit's.
  if (changed) themeUi.set({ brandApplied: true })
  else notify.info("This theme has your brand kit already", { id: "brand-kit" })
  return true
}
