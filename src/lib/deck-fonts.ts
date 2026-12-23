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

/** How long to wait before trying a face that wouldn't load again. */
export const RETRY_MS = 1000

const TRIES = 3

/** Text falls back to its next font until the face loads. */
function add(f: DeckFont, key: string, tries = TRIES): void {
  added.add(key)
  const face = new FontFace(f.family, `url("${convertFileSrc(f.path)}")`, {
    weight: String(f.weight),
    style: f.style,
  })
  document.fonts.add(face)
  face.load().catch((e: unknown) => {
    document.fonts.delete(face)
    if (tries > 1) return void setTimeout(() => add(f, key, tries - 1), RETRY_MS)
    added.delete(key)
    console.error(`[fonts] ${f.family} did not load`, e)
  })
}

/**
 * Add every font that came with a deck to this window and load it now, so a
 * slide never reaches the screen in a fallback font and then changes. Faces
 * are usually a few hundred KB each. Safe to call again: a face already added
 * is skipped, and one that couldn't load is tried again.
 */
export async function loadDeckFonts(): Promise<void> {
  if (typeof FontFace === "undefined" || typeof document === "undefined") return
  const fonts = await invoke<DeckFont[]>("deck_fonts")
  for (const f of fonts) {
    const key = `${f.family}|${f.weight}|${f.style}|${f.path}`
    if (!added.has(key)) add(f, key)
  }
}

/** Load the deck fonts now and again whenever an import adds some. */
export function initDeckFonts(): void {
  const load = () =>
    loadDeckFonts().catch((e: unknown) => console.error("[fonts] deck fonts did not load", e))
  void load()
  void listen(DECK_FONTS_CHANGED, load).catch(() => {})
}
