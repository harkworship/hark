/** The scripture and song themes on disk: broadcast-themes.json. */
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { firstBad, isBroadcastTheme } from "@/lib/saved-shape"
import type { BroadcastTheme } from "@/types"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { normalizeLegacyTransition } from "@/lib/transition"
import { normalizeTheme } from "@/lib/theme-normalize"
import { keepOwnArea } from "@/lib/song-style"
import { useBroadcastStore } from "./store"
import type { BroadcastState } from "./state"

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null

async function getThemeStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("broadcast-themes.json")
  }
  return tauriStore
}

export function hydrateBroadcastThemes(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getThemeStore()
    const rawThemes = await store.get("customThemes")
    if (rawThemes !== undefined && rawThemes !== null) {
      // A bad theme rejects before anything is published or saved, so startup
      // reports the themes and their file stays as it was.
      const bad = firstBad(rawThemes, "themes", isBroadcastTheme)
      if (bad !== -1) throw new Error(`Theme ${bad + 1} is not a valid theme`)
    }
    const customThemes = rawThemes as BroadcastTheme[] | undefined
    const scriptureId = await store.get("scriptureThemeId")
    const songId = await store.get("songThemeId")
    // Older saves had one active theme. It seeds both per-type defaults.
    const legacyId = await store.get("activeThemeId")
    // Saves from before the Song designer have no format. Their hymns keep
    // the text area they were made with.
    const format = (await store.get("themeFormat")) as number | undefined

    const patch: Partial<BroadcastState> = {}
    if (customThemes && Array.isArray(customThemes) && customThemes.length > 0) {
      // Older saves stored the transition as `{type:"scale", duration}`.
      // Coerce it into the current TransitionSpec shape.
      const migrated = customThemes.map((t) => {
        const theme = normalizeTheme({
          ...t,
          transition: normalizeLegacyTransition(t.transition),
        })
        return (format ?? 1) < THEME_FORMAT ? keepOwnArea(theme) : theme
      })
      patch.themes = [...BUILTIN_THEMES, ...migrated]
    }
    // A chosen theme can be gone, as when an older Hark had it built in. The
    // default stands then, so every screen and list uses the same theme.
    const themes = patch.themes ?? useBroadcastStore.getState().themes
    const existing = (saved: unknown) => themes.find((t) => t.id === saved)?.id
    const scripture = existing(scriptureId) ?? existing(legacyId)
    const song = existing(songId) ?? existing(legacyId)
    if (scripture) patch.scriptureThemeId = scripture
    if (song) patch.songThemeId = song

    if (Object.keys(patch).length > 0) {
      useBroadcastStore.setState(patch)
    }

    // Save on change, debounced.
    useBroadcastStore.subscribe((state, prevState) => {
      const changed =
        state.themes !== prevState.themes ||
        state.scriptureThemeId !== prevState.scriptureThemeId ||
        state.songThemeId !== prevState.songThemeId
      if (!changed) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistBroadcastThemes(useBroadcastStore.getState()))
      }, SAVE_DEBOUNCE_MS)
    })
  })()
  return hydrationPromise
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500
/** 2: themes saved with the Song designer. */
const THEME_FORMAT = 2

async function writeBroadcastThemes(state: BroadcastState): Promise<void> {
  const store = await getThemeStore()
  const customThemes = state.themes.filter((t) => !t.builtin)
  await store.set("customThemes", customThemes)
  await store.set("scriptureThemeId", state.scriptureThemeId)
  await store.set("songThemeId", state.songThemeId)
  await store.set("themeFormat", THEME_FORMAT)
  await store.save()
}

function persistBroadcastThemes(state: BroadcastState): Promise<void> {
  return saveOrReport("broadcast-themes.json", "scripture and song themes", () =>
    writeBroadcastThemes(state),
  )
}

/**
 * Write the themes now if a write is waiting, and wait for it. A failed write
 * reports itself. Used before the window closes.
 */
export function flushBroadcastThemes(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() => persistBroadcastThemes(useBroadcastStore.getState()))
  }
  return pendingSave
}

/**
 * Write the themes to disk now, after any write already under way. Rejects
 * when the write fails, so the Studio can say so.
 */
export function saveBroadcastThemes(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  const write = pendingSave.then(() => writeBroadcastThemes(useBroadcastStore.getState()))
  pendingSave = write.catch(() => undefined)
  return write
}
