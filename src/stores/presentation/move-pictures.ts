import { moveMedia } from "@/lib/media-move"

/** Move embedded pictures into the deck-media folder. A failure keeps the data URLs, which still draw. */
export async function tryMove<T>(value: T): Promise<{ value: T; changed: boolean }> {
  try {
    return await moveMedia(value)
  } catch (e) {
    console.error("[decks] pictures were not moved out of a deck", e)
    return { value, changed: false }
  }
}

/** How long the library and the themes wait after a change before they are written. */
export const SAVE_DEBOUNCE_MS = 500
