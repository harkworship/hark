import { create } from "zustand"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport, soundItems } from "@/lib/saved-store"
import { isSavedMedia, withSavedVolume } from "@/lib/saved-shape"
import type { MediaItem } from "@/types"

interface MediaState {
  /** The imported media library (persisted). */
  items: MediaItem[]
  /** Files whose item was removed, for the next start to delete (persisted). */
  leftovers: string[]
  addItems: (items: MediaItem[]) => void
  removeItem: (id: string) => void
  /** Persist a settings change (fit/loop/mute) back to the library entry. */
  updateItem: (id: string, patch: Partial<MediaItem>) => void
  /** Rename a library item (persisted). */
  renameItem: (id: string, name: string) => void
}

export const useMediaStore = create<MediaState>((set) => ({
  items: [],
  leftovers: [],
  addItems: (incoming) =>
    set((state) => {
      // Dedupe by stored path so re-importing the same file is a no-op.
      const seen = new Set(state.items.map((i) => i.path))
      const fresh = incoming.filter((i) => !seen.has(i.path))
      const back = new Set(incoming.map((i) => i.path))
      return {
        items: [...fresh, ...state.items],
        leftovers: state.leftovers.filter((path) => !back.has(path)),
      }
    }),
  removeItem: (id) =>
    set((state) => {
      const item = state.items.find((i) => i.id === id)
      if (!item) return state
      return {
        items: state.items.filter((i) => i.id !== id),
        leftovers: [...state.leftovers, item.path],
      }
    }),
  updateItem: (id, patch) =>
    set((state) => ({
      items: state.items.map((i) => (i.id === id ? { ...i, ...patch } : i)),
    })),
  renameItem: (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    set((state) => ({
      items: state.items.map((i) => (i.id === id ? { ...i, name: trimmed } : i)),
    }))
  },
}))

/** Whether the library has this file. Windows and Macs ignore case, and Macs how accents are written. */
function inLibrary(path: string): boolean {
  const same = (p: string) => p.normalize("NFC").toLowerCase()
  return useMediaStore.getState().items.some((i) => same(i.path) === same(path))
}

/**
 * Delete the files of removed items that nothing saved names. A theme, deck or
 * schedule row may play the same file. Only at startup: later on, an open
 * editor, its undo or a running import can use one before anything saved says so.
 */
export async function deleteLeftovers(): Promise<void> {
  const paths = useMediaStore.getState().leftovers.filter((path) => !inLibrary(path))
  if (paths.length === 0) return
  const spellings = (path: string) => [path, path.normalize("NFC"), path.normalize("NFD")]
  const failed = (e: unknown) => console.error("[media] a removed file is still on the disk", e)
  let unused: Set<string>
  try {
    unused = new Set(await invoke<string[]>("unused_media", { paths: paths.flatMap(spellings) }))
  } catch (e) {
    return failed(e)
  }
  for (const path of paths) {
    if (inLibrary(path) || !spellings(path).every((p) => unused.has(p))) continue
    try {
      await invoke("delete_media", { path })
      useMediaStore.setState((s) => ({ leftovers: s.leftovers.filter((p) => p !== path) }))
    } catch (e) {
      failed(e)
    }
  }
}

// The media library persists through tauri-plugin-store. `src` is an
// asset-protocol URL rebuilt from `path` on load and never stored.

interface PersistedMedia {
  id: string
  kind: "image" | "video"
  path: string
  name: string
  fit: MediaItem["fit"]
  loop: boolean
  mute: boolean
  volume?: number
  onEnd?: MediaItem["onEnd"]
  inPoint?: number
  outPoint?: number
  frame?: MediaItem["frame"]
  addedAt?: number
}

let tauriStore: Store | null = null
let hydrationPromise: Promise<number> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500

async function getMediaStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("media-library.json")
  }
  return tauriStore
}

/** Load the library. Resolves with how many damaged entries were left out. */
export function hydrateMedia(): Promise<number> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getMediaStore()
    const { sound: saved, leftOut } = await soundItems<PersistedMedia>(
      "media-library.json",
      "media items",
      (await store.get("items")) ?? [],
      isSavedMedia,
    )
    if (saved.length > 0) {
      const items: MediaItem[] = saved.map((m) => ({
        ...withSavedVolume(m),
        src: convertFileSrc(m.path),
      }))
      useMediaStore.setState({ items })
    }
    const leftovers = await store.get("leftovers")
    if (Array.isArray(leftovers))
      useMediaStore.setState({ leftovers: leftovers.filter((p) => typeof p === "string") })
    useMediaStore.subscribe((state, prev) => {
      if (state.items === prev.items && state.leftovers === prev.leftovers) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistMedia(useMediaStore.getState()))
      }, SAVE_DEBOUNCE_MS)
    })
    // Written without the damaged entries, so the next start doesn't count them again.
    if (leftOut > 0) pendingSave = persistMedia(useMediaStore.getState())
    return leftOut
  })()
  return hydrationPromise
}

/**
 * Write the library now if a write is waiting, and wait for it. A failed write
 * reports itself. Used before the window closes.
 */
export function flushMedia(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() => persistMedia(useMediaStore.getState()))
  }
  return pendingSave
}

function persistMedia({ items, leftovers }: MediaState): Promise<void> {
  return saveOrReport("media-library.json", "media library", async () => {
    const store = await getMediaStore()
    // Persist everything except the derived `src` (recomputed on load).
    const persisted: PersistedMedia[] = items.map((m) => ({
      id: m.id,
      kind: m.kind,
      path: m.path,
      name: m.name,
      fit: m.fit,
      loop: m.loop,
      mute: m.mute,
      volume: m.volume,
      onEnd: m.onEnd,
      inPoint: m.inPoint,
      outPoint: m.outPoint,
      frame: m.frame,
      addedAt: m.addedAt,
    }))
    await store.set("items", persisted)
    await store.set("leftovers", leftovers)
    await store.save()
  })
}
