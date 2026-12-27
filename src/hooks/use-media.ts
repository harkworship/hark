import { useCallback } from "react"
import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { pickFiles } from "@/engine/pick"
import { useMediaStore } from "@/stores/media-store"
import { scheduleActions } from "@/stores/schedule-store"
import type { ImportedMediaFile, MediaItem } from "@/types"
import { fileBytes, sendFile } from "@/lib/file-bytes"
import { errorText } from "@/lib/error-text"

export const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]
export const VIDEO_EXTS = ["mp4", "webm", "mov", "mkv", "m4v"]
const MEDIA_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS])

// Dropped files have no path, so their bytes travel over IPC and the whole file
// is held in memory twice. Cap it to keep the webview from spiking; larger
// files should go through Import, which copies by path with no size limit.
const DROP_MAX_BYTES = 100 * 1024 * 1024 // 100 MB

function isMediaPath(p: string): boolean {
  return MEDIA_EXTS.has(p.split(".").pop()?.toLowerCase() ?? "")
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

/** An import quicker than this says nothing: a message that flashes past only distracts. */
const SAY_AFTER_MS = 600

/** Numbers each import. Two can run at once, and each has its own message. */
let imports = 0

/** Name the file being copied while a slow import, such as a long video, runs. */
function slowImport() {
  const id = `media-copy-${++imports}`
  let title = ""
  let busy: { done: () => void } | undefined
  const say = () => (busy = notify.busy(title, { id }))
  const timer = setTimeout(say, SAY_AFTER_MS)
  return {
    now(name: string) {
      title = `Importing ${name}…`
      if (busy) say()
    },
    end() {
      clearTimeout(timer)
      busy?.done()
    },
  }
}

/** What the last import couldn't take is old news once another one starts. */
function forgetLast() {
  notify.clear("media-kind")
  notify.clear("media-import")
}

/** Name the dropped files the library can't use, and say which kinds it can. */
function refuse(files: File[]) {
  const one = files.length === 1
  notify.error(`Hark can't use ${one ? files[0]!.name : `${files.length} files`}`, {
    id: "media-kind",
    detail: `${one ? "" : `${files.map((f) => f.name).join(", ")}. `}Media takes PNG, JPG, GIF, WebP, BMP and AVIF pictures, and MP4, WebM, MOV, MKV and M4V videos.`,
  })
}

/**
 * Copy files into the library one at a time, so one that can't be copied
 * doesn't lose the others, and name the ones that didn't make it. Returns the
 * library items of those that did, also one that was there already.
 */
async function addEach<T>(
  files: T[],
  nameOf: (file: T) => string,
  copy: (file: T) => Promise<ImportedMediaFile[]>,
): Promise<MediaItem[]> {
  const added: MediaItem[] = []
  const paths = new Set<string>()
  const failed: { name: string; why: string }[] = []
  const slow = slowImport()
  for (const file of files) {
    slow.now(nameOf(file))
    try {
      const copied = await copy(file)
      copied.forEach((f) => paths.add(f.path))
      // One the library has already is left alone now, not at the end. By then
      // the operator may have deleted it, and it would come back with no file.
      const have = new Set(useMediaStore.getState().items.map((i) => i.path))
      added.push(...copied.filter((f) => !have.has(f.path)).map(toMediaItem))
    } catch (err) {
      console.error("[media] import failed", err)
      failed.push({ name: nameOf(file), why: errorText(err) })
    }
  }
  slow.end()
  if (added.length > 0) useMediaStore.getState().addItems(added)
  if (failed.length > 0) {
    const one = failed.length === 1
    notify.error(`Couldn't import ${one ? failed[0]!.name : `${failed.length} files`}`, {
      id: "media-import",
      detail: one ? failed[0]!.why : `${failed.map((f) => f.name).join(", ")}. ${failed[0]!.why}`,
    })
  }
  return useMediaStore.getState().items.filter((i) => paths.has(i.path))
}

/** Copy the given file paths into the library (ignores non-media files). */
export async function importMediaPaths(paths: string[]): Promise<MediaItem[]> {
  const media = paths.filter(isMediaPath)
  if (media.length > 0) forgetLast()
  return addEach(
    media,
    (path) => path.split(/[\\/]/).pop() ?? path,
    (path) => invoke("import_media", { paths: [path] }),
  )
}

export function useMedia() {
  const items = useMediaStore((s) => s.items)

  /** Open a file picker, copy the chosen files into the library, store them. */
  const importFiles = useCallback(async () => {
    await importMediaPaths(
      await pickFiles([
        { name: "Media", extensions: [...IMAGE_EXTS, ...VIDEO_EXTS] },
        { name: "Images", extensions: IMAGE_EXTS },
        { name: "Videos", extensions: VIDEO_EXTS },
      ]),
    )
  }, [])

  /** Import files dropped from the OS. They have no path, so send the bytes. */
  const importDroppedFiles = useCallback(async (files: File[]) => {
    const media = files.filter((f) => isMediaPath(f.name))
    const other = files.filter((f) => !isMediaPath(f.name))
    forgetLast()
    if (other.length > 0) refuse(other)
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
    await addEach(
      allowed,
      (file) => file.name,
      async (file) => sendFile("import_media_bytes", file.name, await fileBytes(file)),
    )
  }, [])

  /** Cue an image/video into Preview (Take to go live). */
  const present = useCallback((media: MediaItem) => {
    scheduleActions.cueMedia(media)
  }, [])

  const remove = useCallback((id: string) => {
    useMediaStore.getState().removeItem(id)
  }, [])

  return { items, importFiles, importPaths: importMediaPaths, importDroppedFiles, present, remove }
}
