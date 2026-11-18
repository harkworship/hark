import { create } from "zustand"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { load, type Store } from "@tauri-apps/plugin-store"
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
    if (item) void invoke("delete_media", { path: item.path }).catch(() => {})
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

// ── Persistence (tauri-plugin-store) — the media library survives restarts ──
// `src` (an asset-protocol URL) is recomputed from `path` on load, never stored.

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
  addedAt?: number
}

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500

async function getMediaStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load("media-library.json", { autoSave: false, defaults: {} })
  }
  return tauriStore
}

export function hydrateMedia(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getMediaStore()
      const saved = (await store.get("items")) as PersistedMedia[] | undefined
      if (saved && Array.isArray(saved) && saved.length > 0) {
        const items: MediaItem[] = saved.map((m) => ({
          ...m,
          src: convertFileSrc(m.path),
        }))
        useMediaStore.setState({ items })
      }
      useMediaStore.subscribe((state, prev) => {
        if (state.items === prev.items) return
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = setTimeout(() => {
          saveTimer = null
          pendingSave = pendingSave.then(() =>
            persistMedia(useMediaStore.getState().items),
          )
        }, SAVE_DEBOUNCE_MS)
      })
    } catch {
      console.warn("[media] Failed to load persisted media library, using empty")
    }
  })()
  return hydrationPromise
}

async function persistMedia(items: MediaItem[]): Promise<void> {
  try {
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
      addedAt: m.addedAt,
    }))
    await store.set("items", persisted)
    await store.save()
  } catch {
    console.warn("[media] Failed to persist media library")
  }
}
