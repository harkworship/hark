import { create } from "zustand"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { mediaInUse } from "@/lib/media-in-use"
import { firstBad, isSavedMedia, withSavedVolume } from "@/lib/saved-shape"
import type { MediaItem } from "@/types"

interface MediaState {
  /** The imported media library (persisted). */
  items: MediaItem[]
  addItems: (items: MediaItem[]) => void
  removeItem: (id: string) => void
  /** Persist a settings change (fit/loop/mute) back to the library entry. */
  updateItem: (id: string, patch: Partial<MediaItem>) => void
  /** Rename a library item (persisted). */
  renameItem: (id: string, name: string) => void
}

export const useMediaStore = create<MediaState>((set) => ({
  items: [],
  addItems: (incoming) =>
    set((state) => {
      // Dedupe by stored path so re-importing the same file is a no-op.
      const seen = new Set(state.items.map((i) => i.path))
      const fresh = incoming.filter((i) => !seen.has(i.path))
      return { items: [...fresh, ...state.items] }
    }),
  removeItem: (id) => {
    const item = useMediaStore.getState().items.find((i) => i.id === id)
    // A theme, deck or schedule row plays this same file, so it outlives the library's entry.
    if (item && !mediaInUse(item)) {
      void invoke("delete_media", { path: item.path }).catch(() => {})
    }
    set((state) => ({ items: state.items.filter((i) => i.id !== id) }))
  },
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
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500

async function getMediaStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("media-library.json")
  }
  return tauriStore
}

export function hydrateMedia(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getMediaStore()
    const raw = await store.get("items")
    if (raw !== undefined && raw !== null) {
      // A bad entry rejects before anything is published or saved, so startup
      // reports the library and its file stays as it was.
      const bad = firstBad(raw, "media items", isSavedMedia)
      if (bad !== -1) throw new Error(`Media item ${bad + 1} is not a valid item`)
    }
    const saved = raw as PersistedMedia[] | undefined
    if (saved && saved.length > 0) {
      const items: MediaItem[] = saved.map((m) => ({
        ...withSavedVolume(m),
        src: convertFileSrc(m.path),
      }))
      useMediaStore.setState({ items })
    }
    useMediaStore.subscribe((state, prev) => {
      if (state.items === prev.items) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistMedia(useMediaStore.getState().items))
      }, SAVE_DEBOUNCE_MS)
    })
  })()
  return hydrationPromise
}

function persistMedia(items: MediaItem[]): Promise<void> {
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
    await store.save()
  })
}
