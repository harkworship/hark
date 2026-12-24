/** Opening the studio, its keys, and leaving it. */
import { useBroadcastStore, useSongStore } from "@/stores"
import {
  showHymn,
  scheduleMeasure,
  rebuildHymn,
  scheduleRebuild,
  hasPicture,
  unhoverLook,
  dropPicks,
  cancelMeasure,
  cancelRebuild,
  stopPlay,
  leaveLook,
  undo,
  redo,
  save,
  stepSlide,
} from "../actions"
import { invoke } from "@tauri-apps/api/core"
import { shallow } from "zustand/shallow"
import type { BroadcastTheme } from "@/types/broadcast"
import type { SongSummary } from "@/types"
import { songOf } from "@/search/data"
import type { ThemeMode } from "../studio-ui"
import { themeUi, useThemeUi } from "../studio-ui"
import { hydrateBrandKit } from "@/stores/brand-store"
import { songSlideRules } from "@/lib/song-slides"
import { refocusIfLost } from "../focus"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { bs } from "../actions/edit"
import { makeStudioKey } from "../../slides/studio-keys"
import { stepZoom } from "../../slides/studio-ui"

/**
 * The hymn the Song designer shows: the song open in the Songs panel, else
 * the first song of the chosen hymnal. When no hymnal can be read the
 * built-in sample stays. `live` turns false once the studio closes.
 */
async function loadHymn(live: () => boolean): Promise<void> {
  const songs = useSongStore.getState()
  if (songs.selectedSong?.sections.length) {
    showHymn(songs.selectedSong)
    return
  }
  try {
    const rows = await invoke<SongSummary[] | undefined>("list_songs", {
      hymnal: songs.selectedHymnal,
      limit: 1,
    })
    const first = rows?.[0]
    if (!first || !live()) return
    const song = await songOf(first.hymnalSlug, first.id)
    if (song?.sections.length && live()) showHymn(song)
  } catch {
    // No hymnal to read: the sample hymn stays, and the stage says it is a sample.
  }
}

/**
 * What a new session counts as saved. That is the draft itself, unless it
 * already has edits, as when the studio is tried again after a crash. Then it
 * is the theme on disk, so the edits still show as unsaved.
 */
function savedCopy(draft: BroadcastTheme | null): BroadcastTheme | null {
  const stored = bs().themes.find((t) => t.id === draft?.id)
  if (!draft || !stored) return draft
  return shallow({ ...draft, updatedAt: 0 }, { ...stored, updatedAt: 0 }) ? draft : stored
}

/**
 * Start a session and keep the readability line current while the studio is
 * open. It measures after the draft, the look on trial or the sample changes.
 */
export function startStudio(mode: ThemeMode): () => void {
  let live = true
  const { draftTheme } = bs()
  themeUi.reset(draftTheme, mode)
  themeUi.set({ savedDraft: savedCopy(draftTheme) })
  if (mode === "song") void loadHymn(() => live)
  void hydrateBrandKit()
  scheduleMeasure(0)
  const unDraft = useBroadcastStore.subscribe((s, prev) => {
    if (s.draftTheme && s.draftTheme !== prev.draftTheme) scheduleMeasure()
    // A title slide or a line limit changes the hymn's slides now. Any other
    // change can make a part too long for one slide, so it splits again once
    // edits settle.
    if (mode === "song" && s.draftTheme !== prev.draftTheme) {
      const a = songSlideRules(s.draftTheme)
      const b = songSlideRules(prev.draftTheme)
      if (a.titleSlide !== b.titleSlide || a.linesPerSlide !== b.linesPerSlide) rebuildHymn()
      else scheduleRebuild()
    }
    // Moving the photo ends when the photo goes.
    if (themeUi.get().movePhoto && !hasPicture(s.draftTheme)) themeUi.set({ movePhoto: false })
  })
  const unUi = useThemeUi.subscribe((s, prev) => {
    if (s.trial !== prev.trial || s.samples !== prev.samples) scheduleMeasure(0)
    // Another screen shape splits long sections differently.
    if (mode === "song" && s.previewShape !== prev.previewShape) rebuildHymn()
    // Moving the photo ends when something else is picked or a look goes on trial.
    if (s.movePhoto && (s.sel !== "background" || s.trial)) themeUi.set({ movePhoto: false })
    // A tile that unmounts under the pointer sends no leave, so closing the
    // Looks or Layouts drawer ends its hover.
    const tiles = s.tab === "looks" || s.tab === "layouts"
    if (s.hover && (!tiles || !s.drawerOpen || s.panel)) unhoverLook()
  })
  const unScreen = useOutputStore.subscribe((s, prev) => {
    if (mode === "song" && s.monitor?.size !== prev.monitor?.size) rebuildHymn()
  })
  const unLarge = useSettingsStore.subscribe((s, prev) => {
    if (mode === "song" && s.keepWordsLarge !== prev.keepWordsLarge) rebuildHymn()
  })
  return () => {
    live = false
    dropPicks()
    unDraft()
    unUi()
    unScreen()
    unLarge()
    cancelMeasure()
    cancelRebuild()
    unhoverLook()
    stopPlay()
  }
}

/**
 * Esc backs out one step at a time: a Play run, moving the photo, a hovered
 * look, the look on trial, the before and after split, the side panel, then
 * the pick. It never closes the studio. Returns false when there was nothing
 * left to back out of.
 */
function backOut(): boolean {
  const ui = themeUi.get()
  if (ui.confirm || ui.deleting) themeUi.set({ confirm: null, afterLeave: null, deleting: null })
  else if (ui.play) stopPlay()
  else if (ui.movePhoto) themeUi.set({ movePhoto: false })
  else if (ui.hover) unhoverLook()
  else if (ui.trial) leaveLook()
  else if (ui.compare) themeUi.set({ compare: false })
  else if (ui.panel) themeUi.set({ panel: null })
  else if (ui.sel) themeUi.set({ sel: null })
  else return false
  refocusIfLost()
  return true
}

export const onStudioKey = makeStudioKey({
  back: backOut,
  undo,
  redo,
  save: () => void save(),
  zoom: (step) => {
    const ui = themeUi.get()
    themeUi.set({ zoom: step === null ? null : stepZoom(ui.zoom ?? ui.fitScale, step) })
  },
  other: (e, mod) => {
    if (mod || themeUi.get().mode !== "song" || (e.key !== "PageDown" && e.key !== "PageUp"))
      return false
    stepSlide(e.key === "PageDown" ? 1 : -1)
    return true
  },
})
