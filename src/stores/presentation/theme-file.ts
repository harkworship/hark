/** The deck themes on disk: presentation-themes.json. */
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { firstBad, isPresentationTheme, withMasterDefaults } from "@/lib/saved-shape"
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
let themeHydration: Promise<void> | null = null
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

const isKnownKind = (kind: unknown) =>
  kind === undefined || kind === "presentation" || kind === "summary"

/** Themes in the file with a kind this version does not know. Written back as they were. */
let skippedThemes: PresentationTheme[] = []

export function hydratePresentationThemes(): Promise<void> {
  if (themeHydration) return themeHydration
  themeHydration = (async () => {
    const store = await getThemeStore()
    const raw = await store.get("customThemes")
    if (raw !== undefined && raw !== null) {
      // A bad theme rejects before anything is published or saved, as decks do.
      const bad = firstBad(raw, "presentation themes", isPresentationTheme)
      if (bad !== -1) throw new Error(`Presentation theme ${bad + 1} is not a valid theme`)
    }
    // A theme made for a kind this Hark does not know is not loaded as a slide
    // theme. It stays in the file, so a newer Hark finds it again.
    const all = raw as PresentationTheme[] | undefined
    const known = all?.filter((t) => isKnownKind(t.kind))
    skippedThemes = all?.filter((t) => !isKnownKind(t.kind)) ?? []
    if (skippedThemes.length > 0) {
      notify.info(
        skippedThemes.length === 1
          ? "Skipped a theme made for a newer Hark"
          : `Skipped ${skippedThemes.length} themes made for a newer Hark`,
      )
    }
    const withDefaults = known?.map((t) => ({
      ...t,
      master: withMasterDefaults(t.master),
    }))
    // Theme pictures saved as data URLs move into deck-media, and the themes
    // file is written again without them.
    const movedThemes = withDefaults ? await tryMove(withDefaults) : null
    const custom = movedThemes?.value
    const activeId = (await store.get("activeThemeId")) as string | undefined
    const defaultId = (await store.get("defaultPresentationThemeId")) as string | undefined
    const patch: Partial<PresentationState> = {}
    if (custom && custom.length > 0) {
      patch.themes = [...ALL_BUILTIN_THEMES, ...custom]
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
    if (movedThemes?.changed) void writeThemes()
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
