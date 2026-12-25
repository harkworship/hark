/** The deck themes on disk: presentation-themes.json. */
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport, soundItems } from "@/lib/saved-store"
import { isObject, isPresentationTheme, withMasterDefaults } from "@/lib/saved-shape"
import type { PresentationTheme } from "@/types"
import { ALL_BUILTIN_THEMES } from "@/lib/builtin-presentation-themes"
import { notify } from "@/engine/notify"
import { usePresentationStore } from "./store"
import { SAVE_DEBOUNCE_MS, tryMove } from "./move-pictures"
import type { PresentationState } from "./state"

interface ThemesTrigger {
  themes: PresentationTheme[]
  activeThemeId: string | null
  defaultPresentationThemeId: string | null
}

let themeStore: Store | null = null
let themeHydration: Promise<number> | null = null
let themeTimer: ReturnType<typeof setTimeout> | null = null
/** The themes file's last write. It resolves true once that write reached the disk. */
let themePending: Promise<boolean> = Promise.resolve(true)
/** True when the last themes write failed, so the next flush writes again. */
let themeUnsaved = false
/** True once the themes file has been read, so a write cannot replace what was never loaded. */
let themesLoaded = false

async function getThemeStore(): Promise<Store> {
  if (!themeStore) themeStore = await openStore("presentation-themes.json")
  return themeStore
}

/** A theme made for a kind this Hark does not know. */
const isNewerKind = (t: unknown) =>
  isObject(t) && typeof t.kind === "string" && t.kind !== "presentation" && t.kind !== "summary"

/** Themes in the file with a kind this version does not know. Written back as they were. */
let skippedThemes: unknown[] = []

/** Load the themes. Resolves with how many damaged ones were left out. */
export function hydratePresentationThemes(): Promise<number> {
  if (themeHydration) return themeHydration
  themeHydration = (async () => {
    const store = await getThemeStore()
    const { sound, leftOut } = await soundItems<PresentationTheme>(
      "presentation-themes.json",
      "presentation themes",
      (await store.get("customThemes")) ?? [],
      (t) => isNewerKind(t) || isPresentationTheme(t),
    )
    // A theme made for a kind this Hark does not know is not loaded as a slide
    // theme. It stays in the file, so a newer Hark finds it again.
    skippedThemes = sound.filter(isNewerKind)
    const known = sound.filter((t) => !isNewerKind(t))
    if (skippedThemes.length > 0) {
      notify.info(
        skippedThemes.length === 1
          ? "Skipped a theme made for a newer Hark"
          : `Skipped ${skippedThemes.length} themes made for a newer Hark`,
      )
    }
    const withDefaults = known.map((t) => ({
      ...t,
      master: withMasterDefaults(t.master),
    }))
    // Theme pictures saved as data URLs move into deck-media, and the themes
    // file is written again without them.
    const moved = await tryMove(withDefaults)
    const activeId = (await store.get("activeThemeId")) as string | undefined
    const defaultId = (await store.get("defaultPresentationThemeId")) as string | undefined
    const patch: Partial<PresentationState> = {}
    if (moved.value.length > 0) {
      patch.themes = [...ALL_BUILTIN_THEMES, ...moved.value]
    }
    if (activeId) patch.activeThemeId = activeId
    if (defaultId) patch.defaultPresentationThemeId = defaultId
    if (Object.keys(patch).length > 0) usePresentationStore.setState(patch)

    usePresentationStore.subscribe((state: ThemesTrigger, prev: ThemesTrigger) => {
      if (
        state.themes === prev.themes &&
        state.activeThemeId === prev.activeThemeId &&
        state.defaultPresentationThemeId === prev.defaultPresentationThemeId
      )
        return
      if (themeTimer) clearTimeout(themeTimer)
      themeTimer = setTimeout(writeThemes, SAVE_DEBOUNCE_MS)
    })
    themesLoaded = true
    // Written without the damaged themes, so the next start doesn't count them again.
    if (moved.changed || leftOut > 0) void writeThemes()
    return leftOut
  })()
  return themeHydration
}

function writeThemes(): Promise<boolean> {
  if (themeTimer) clearTimeout(themeTimer)
  themeTimer = null
  themePending = themePending.then(() => persistThemes(usePresentationStore.getState()))
  return themePending
}

/**
 * Write the themes now instead of after the pause, and wait for it. Resolves
 * true only once the latest themes are on disk, and false if the write failed
 * or the file never loaded, so a failed read is not written over.
 */
export async function flushPresentationThemes(): Promise<boolean> {
  if (themeHydration) await themeHydration.catch(() => {})
  if (!themesLoaded) return false
  return themeTimer || themeUnsaved ? writeThemes() : themePending
}

/** Save the themes. Resolves true once the file holds them. */
async function persistThemes(state: ThemesTrigger): Promise<boolean> {
  let saved = false
  await saveOrReport("presentation-themes.json", "presentation themes", async () => {
    const store = await getThemeStore()
    const custom = state.themes.filter((t) => !t.builtin)
    const moved = await tryMove(custom)
    await store.set("customThemes", [...moved.value, ...skippedThemes])
    await store.set("activeThemeId", state.activeThemeId)
    await store.set("defaultPresentationThemeId", state.defaultPresentationThemeId)
    await store.save()
    saved = true
    if (moved.changed && usePresentationStore.getState().themes === state.themes) {
      const by = new Map(moved.value.map((t) => [t.id, t]))
      usePresentationStore.setState({ themes: state.themes.map((t) => by.get(t.id) ?? t) })
    }
  })
  themeUnsaved = !saved
  return saved
}
