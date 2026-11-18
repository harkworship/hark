import { useCallback } from "react"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import { useMediaStore } from "@/stores/media-store"
import { scheduleActions } from "@/stores/schedule-store"
import type { ImportedMediaFile, MediaItem } from "@/types"

const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]
const VIDEO_EXTS = ["mp4", "webm", "mov", "mkv", "m4v"]
const MEDIA_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS])

// Dropped files travel as base64 over IPC (no real path available), so the whole
// file is held in memory twice. Cap it to keep the webview from spiking; larger
// files should go through Import, which copies by path with no size limit.
const DROP_MAX_BYTES = 100 * 1024 * 1024 // 100 MB

function isMediaPath(p: string): boolean {
  return MEDIA_EXTS.has(p.split(".").pop()?.toLowerCase() ?? "")
}

/** Base64-encode a dropped File's bytes (chunked so large files don't overflow). */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

/** Turn the Rust import result into a display-ready library item. */
function toMediaItem(file: ImportedMediaFile): MediaItem {
  return {
    id: crypto.randomUUID(),
    kind: file.kind,
    src: convertFileSrc(file.path),
    path: file.path,
    name: file.name,
    fit: "contain",
    loop: file.kind === "video",
    mute: true,
    volume: 1,
    onEnd: "hold",
    addedAt: Date.now(),
  }
}

export function useMedia() {
  const items = useMediaStore((s) => s.items)

  /** Copy the given file paths into the library (ignores non-media files). */
  const importPaths = useCallback(async (paths: string[]) => {
    const media = paths.filter(isMediaPath)
    if (media.length === 0) return
    try {
      const files = await invoke<ImportedMediaFile[]>("import_media", {
        paths: media,
      })
      useMediaStore.getState().addItems(files.map(toMediaItem))
    } catch (err) {
      console.error("[media] import failed", err)
    }
  }, [])

  /** Open a file picker, copy the chosen files into the library, store them. */
  const importFiles = useCallback(async () => {
    const selected = await open({
      multiple: true,
      filters: [
        { name: "Media", extensions: [...IMAGE_EXTS, ...VIDEO_EXTS] },
        { name: "Images", extensions: IMAGE_EXTS },
        { name: "Videos", extensions: VIDEO_EXTS },
      ],
    })
    if (!selected) return
    const paths = Array.isArray(selected) ? selected : [selected]
    await importPaths(paths)
  }, [importPaths])

  /** Import files dropped from the OS. They have no path, so send the bytes. */
  const importDroppedFiles = useCallback(async (files: File[]) => {
    const media = files.filter((f) => isMediaPath(f.name))
    if (media.length === 0) return

    const oversized = media.filter((f) => f.size > DROP_MAX_BYTES)
    const allowed = media.filter((f) => f.size <= DROP_MAX_BYTES)
    if (oversized.length > 0) {
      const names = oversized.map((f) => f.name).join(", ")
      notify.error(
        `Too large to drop (${names}). Use Import to add ${
          oversized.length > 1 ? "these files" : "this file"
        }.`,
      )
    }
    if (allowed.length === 0) return

    try {
      const uploads = await Promise.all(
        allowed.map(async (f) => ({ name: f.name, data: await fileToBase64(f) })),
      )
      const imported = await invoke<ImportedMediaFile[]>("import_media_bytes", {
        files: uploads,
      })
      useMediaStore.getState().addItems(imported.map(toMediaItem))
    } catch (err) {
      console.error("[media] drop import failed", err)
    }
  }, [])

  /** Cue an image/video into Preview (Take to go live). */
  const present = useCallback((media: MediaItem) => {
    scheduleActions.cueMedia(media)
  }, [])

  const remove = useCallback((id: string) => {
    useMediaStore.getState().removeItem(id)
  }, [])

  return { items, importFiles, importPaths, importDroppedFiles, present, remove }
}
