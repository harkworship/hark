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

/**
 * Add every font that came with a deck to this window and load it now, so a
 * slide never reaches the screen in a fallback font and then changes. Faces
 * are usually a few hundred KB each. Safe to call again: a face already added
 * is skipped.
 */
export async function loadDeckFonts(): Promise<void> {
  if (typeof FontFace === "undefined" || typeof document === "undefined") return
  const fonts = await invoke<DeckFont[]>("deck_fonts")
  for (const f of fonts) {
    const key = `${f.family}|${f.weight}|${f.style}|${f.path}`
    if (added.has(key)) continue
    added.add(key)
    const face = new FontFace(f.family, `url("${convertFileSrc(f.path)}")`, {
      weight: String(f.weight),
      style: f.style,
    })
    document.fonts.add(face)
    // A face that can't load is dropped quietly: the text falls back to its next font.
    void face.load().catch(() => document.fonts.delete(face))
  }
}

/** Load the deck fonts now and again whenever an import adds some. */
export function initDeckFonts(): void {
  const load = () =>
    loadDeckFonts().catch((e: unknown) => console.error("[fonts] deck fonts did not load", e))
  void load()
  void listen(DECK_FONTS_CHANGED, load).catch(() => {})
}
