import { convertFileSrc } from "@tauri-apps/api/core"
import { isKitArtRef, kitArtUrl } from "@/lib/kit-art"

/** A picture in the deck picture store, named by its content: `deck-media/<16 hex>.<ext>`. */
export type MediaRef = `deck-media/${string}`

const MEDIA_REF = /^deck-media\/[0-9a-f]{16}\.[a-z0-9]{1,5}$/

let root: string | null = null

/** Set once at boot to the app's local data folder, which holds `deck-media/`. */
export function setMediaRoot(dir: string) {
  root = dir.replace(/[\\/]+$/, "")
}

export function isMediaRef(src: string | null | undefined): src is MediaRef {
  return !!src && MEDIA_REF.test(src)
}

/**
 * A URL the webview can load for a media ref, or for a `kit:<kit>/<name>` picture that ships
 * with Hark. Anything else (data URLs, asset URLs) passes through.
 */
export function mediaUrl(src: string | null | undefined): string {
  if (!src) return ""
  if (isKitArtRef(src)) return kitArtUrl(src)
  if (!isMediaRef(src) || !root) return src
  return convertFileSrc(`${root}/${src}`)
}

/**
 * A URL for the file a video's `path` names. A deck that came from a
 * `.harkpres` file holds a media ref, and one made here holds a path in the
 * media library.
 */
export function fileUrl(path: string): string {
  return isMediaRef(path) ? mediaUrl(path) : convertFileSrc(path)
}
