import { invoke } from "@tauri-apps/api/core"
import { isMediaRef } from "@/lib/media-ref"

/** A picture embedded as a data URL, as older decks and imports hold them. */
const DATA_URL = /^data:image\/[\w.+-]+[;,]/

function collect(value: unknown, data: Set<string>) {
  if (typeof value === "string") {
    if (DATA_URL.test(value)) data.add(value)
  } else if (Array.isArray(value)) {
    for (const v of value) collect(v, data)
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collect(v, data)
  }
}

function replace<T>(value: T, map: Map<string, string>): T {
  if (typeof value === "string") return (map.get(value) ?? value) as T
  if (Array.isArray(value)) return value.map((v: unknown) => replace(v, map)) as T
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, map)])) as T
  }
  return value
}

/**
 * Move every embedded picture in `value` into the deck picture store and put
 * its `deck-media/<hash>.<ext>` ref in its place. `value` is not changed.
 * When nothing needed moving the same object comes back with `changed` false,
 * so a caller can tell with `===`. A picture Hark can't store keeps its data
 * URL, which still draws.
 */
export async function moveMedia<T>(value: T): Promise<{ value: T; changed: boolean }> {
  const data = new Set<string>()
  collect(value, data)
  if (data.size === 0) return { value, changed: false }
  const urls = [...data]
  const refs = await invoke<(string | null)[]>("media_from_data_urls", { urls })
  const map = new Map<string, string>()
  urls.forEach((url, i) => {
    const ref = refs[i]
    if (ref) map.set(url, ref)
  })
  if (map.size === 0) return { value, changed: false }
  return { value: replace(value, map), changed: true }
}

/** Every deck picture ref `value` names. */
export function mediaRefsIn(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (isMediaRef(value)) out.add(value)
  } else if (Array.isArray(value)) {
    for (const v of value) mediaRefsIn(v, out)
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) mediaRefsIn(v, out)
  }
  return out
}

/**
 * Copy media library pictures, given their paths, into the deck picture store
 * so a deck can carry them. Each answer is the ref, or null where Hark
 * couldn't store that picture.
 */
export async function libraryPictures(paths: string[]): Promise<(string | null)[]> {
  if (paths.length === 0) return []
  const names = paths.map((p) => p.split(/[\\/]/).pop() ?? "")
  try {
    const refs = await invoke<(string | null)[]>("media_from_library", { names })
    return names.map((_n, i) => (isMediaRef(refs[i]) ? refs[i] : null))
  } catch {
    return names.map(() => null)
  }
}
