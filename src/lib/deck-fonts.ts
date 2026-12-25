import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

/** Sent by the backend when a deck brings fonts this computer didn't have. */
export const DECK_FONTS_CHANGED = "deck-fonts-changed"

interface DeckFont {
  family: string
  weight: number
  style: string
  path: string
}

const added = new Set<string>()
/** Fonts already named to the operator. */
const named = new Set<string>()

/** How long to wait before trying a face that wouldn't load again. */
export const RETRY_MS = 1000

const TRIES = 3

/** Called with the fonts that never loaded, each named once. */
type OnMissing = (families: string[]) => void

/** Text falls back to its next font until the face loads. Resolves false if it never does. */
async function add(f: DeckFont, key: string): Promise<boolean> {
  added.add(key)
  for (let tries = TRIES; ; tries--) {
    const face = new FontFace(f.family, `url("${convertFileSrc(f.path)}")`, {
      weight: String(f.weight),
      style: f.style,
    })
    document.fonts.add(face)
    try {
      await face.load()
      return true
    } catch (e) {
      document.fonts.delete(face)
      if (tries === 1) {
        added.delete(key)
        console.error(`[fonts] ${f.family} did not load`, e)
        return false
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  }
}

/**
 * Add every font that came with a deck to this window and load it now, so a
 * slide never reaches the screen in a fallback font and then changes. Faces
 * are usually a few hundred KB each. Safe to call again: a face already added
 * is skipped, and one that couldn't load is tried again.
 */
export async function loadDeckFonts(onMissing?: OnMissing): Promise<void> {
  if (typeof FontFace === "undefined" || typeof document === "undefined") return
  const fonts = await invoke<DeckFont[]>("deck_fonts")
  const failed = new Set<string>()
  const loads = fonts.flatMap((f) => {
    const key = `${f.family}|${f.weight}|${f.style}|${f.path}`
    if (added.has(key)) return []
    return add(f, key).then((ok) => void (ok || failed.add(f.family)))
  })
  // Not waited for: slides draw while the faces load.
  void Promise.all(loads).then(() => {
    const missing = [...failed].filter((family) => !named.has(family))
    missing.forEach((family) => named.add(family))
    if (missing.length > 0) onMissing?.(missing)
  })
}

/**
 * Load the deck fonts now and again whenever an import adds some. Only the
 * main window passes `onMissing`, so the screens never raise a notice.
 */
export function initDeckFonts(onMissing?: OnMissing): void {
  const load = () =>
    loadDeckFonts(onMissing).catch((e: unknown) =>
      console.error("[fonts] deck fonts did not load", e),
    )
  void load()
  void listen(DECK_FONTS_CHANGED, load).catch(() => {})
}
