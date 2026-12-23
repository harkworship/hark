import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"

/** What went wrong when the library opened, as the backend names it. */
type LibraryFault = "missing" | "damaged" | "additionsUnread"

const WORDS: Record<LibraryFault, { title: string; detail: string }> = {
  missing: {
    title: "Bibles and hymns didn't open",
    detail:
      "Hark's library file is missing. Slides, media and countdowns still work. Install Hark again to get the Bibles and hymns back.",
  },
  damaged: {
    title: "Bibles and hymns didn't open",
    detail:
      "Hark's library file can't be read. Slides, media and countdowns still work. Restart Hark, and if this comes back, install Hark again.",
  },
  additionsUnread: {
    title: "The Bibles and hymnals you added didn't open",
    detail: "The built-in ones still work, and nothing was deleted. Restart Hark to try again.",
  },
}

/**
 * Tell the operator at start if the library did not open, before they look
 * for a verse and find none. A backend that can't say is only logged: the
 * first lookup reports its own error. Says whether the built-in Bibles opened.
 */
export async function announceLibraryFault(): Promise<boolean> {
  try {
    const fault = await invoke<LibraryFault | null>("library_fault")
    if (fault) notify.error(WORDS[fault].title, { detail: WORDS[fault].detail })
    return !fault || fault === "additionsUnread"
  } catch (e) {
    console.error("[startup] could not ask about the library", e)
    return true
  }
}
