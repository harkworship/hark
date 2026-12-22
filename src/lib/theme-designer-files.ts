import { open } from "@tauri-apps/plugin-dialog"
import { readFile } from "@tauri-apps/plugin-fs"
import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { errorText } from "@/lib/presentation-files"
import type { ImportedMediaFile } from "@/types"

const VIDEO_EXTS = ["mp4", "webm", "mov", "mkv", "m4v"]

/** Run a pick, and say what went wrong instead of leaving the button silent. */
async function orSay(what: string, pick: () => Promise<string | null>): Promise<string | null> {
  try {
    return await pick()
  } catch (err) {
    notify.error(`Couldn't use that ${what}`, { id: "background-pick", detail: errorText(err) })
    return null
  }
}

/**
 * Pick a video for a theme or master background. `import_media` copies the
 * file into the app media folder and we return its stored `path`. The playable
 * `src` comes from `convertFileSrc` at render time. Returns null if cancelled,
 * and when it fails, which the island then says.
 */
export function pickThemeBackgroundVideo(): Promise<string | null> {
  return orSay("video", readVideo)
}

async function readVideo(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    filters: [{ name: "Videos", extensions: VIDEO_EXTS }],
  })
  if (!selected) return null
  const files = await invoke<ImportedMediaFile[]>("import_media", { paths: [selected] })
  return files[0]?.path ?? null
}

/**
 * Pick an image in a native file dialog and return it as a base64 data URL,
 * which survives restarts. Returns null if cancelled, and when it fails, which
 * the island then says.
 */
export function pickThemeBackgroundImage(): Promise<string | null> {
  return orSay("picture", readImage)
}

async function readImage(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"],
      },
    ],
  })
  if (!selected) return null

  const bytes = await readFile(selected)
  const extension = selected.split(".").pop()?.toLowerCase() ?? "png"
  const mimeMap: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
    svg: "image/svg+xml",
  }
  const mime = mimeMap[extension] ?? "image/png"

  let binary = ""
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  const base64 = btoa(binary)
  return `data:${mime};base64,${base64}`
}
