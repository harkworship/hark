import { open, save } from "@tauri-apps/plugin-dialog"
import { readFile, writeTextFile } from "@tauri-apps/plugin-fs"
import type { Presentation } from "@/types"

/**
 * `.harkpres` is a self-contained, portable JSON of one deck: authored images are
 * embedded base64, so the file shares cleanly between machines. PowerPoint-
 * rendered decks (`deck.source`) reference local render PNGs and are NOT
 * portable — callers should refuse to export those.
 */

const HARKPRES_FILTER = { name: "Hark Presentation", extensions: ["harkpres"] }

/** Drop fields that don't travel with a shared file (local render paths). */
function portableDeck(deck: Presentation): Omit<Presentation, "source"> {
  const rest = { ...deck }
  delete rest.source
  return rest
}

/** Adopt a parsed deck as a fresh library item (new id + timestamps). */
function adoptDeck(parsed: Presentation): Presentation {
  const now = Date.now()
  const rest = { ...parsed }
  delete rest.source
  return { ...rest, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
}

/** Validate the minimum shape so a malformed file fails loudly, not silently. */
function assertDeck(parsed: unknown): asserts parsed is Presentation {
  const d = parsed as Partial<Presentation>
  if (!d || typeof d !== "object" || !Array.isArray(d.slides) || !d.size || !d.master) {
    throw new Error("Invalid .harkpres file: missing slides/size/master")
  }
}

/** Parse `.harkpres` bytes into a fresh library deck (drag-drop path). */
export function parseHarkpresBytes(bytes: Uint8Array): Presentation {
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
  assertDeck(parsed)
  return adoptDeck(parsed)
}

/** Export a deck to a `.harkpres` file via the native save dialog. */
export async function exportPresentation(deck: Presentation): Promise<boolean> {
  const safeName = deck.title.replace(/[^a-zA-Z0-9-_ ]/g, "").trim() || "presentation"
  const path = await save({
    defaultPath: `${safeName}.harkpres`,
    filters: [HARKPRES_FILTER],
  })
  if (!path) return false
  await writeTextFile(path, JSON.stringify(portableDeck(deck), null, 2))
  return true
}

/** Read `.harkpres` files at the given paths into fresh library decks. */
export async function importHarkpresPaths(paths: string[]): Promise<Presentation[]> {
  const decks: Presentation[] = []
  for (const path of paths) {
    const bytes = await readFile(path)
    decks.push(parseHarkpresBytes(bytes))
  }
  return decks
}

/** Open one or more `.harkpres` files and return them as fresh library decks. */
export async function importHarkpresFromDisk(): Promise<Presentation[]> {
  const selected = await open({ multiple: true, filters: [HARKPRES_FILTER] })
  if (!selected) return []
  return importHarkpresPaths(Array.isArray(selected) ? selected : [selected])
}
