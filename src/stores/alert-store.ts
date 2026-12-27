/** The alert that is up, how alerts look, and the words the church uses again. Saved in alerts.json. */
import type { Store } from "@tauri-apps/plugin-store"
import { create } from "zustand"
import { notify } from "@/engine/notify"
import {
  FIRST_WORDS,
  HARK_LOOK,
  readLook,
  readWords,
  type AlertLook,
  type AlertUp,
} from "@/lib/alert"
import { openStore, saveOrReport } from "@/lib/saved-store"

interface AlertState {
  /** Up in the room now, or waiting behind Blank with its time still running. */
  up: AlertUp | null
  look: AlertLook
  words: string[]
  setLook: (change: Partial<AlertLook>) => void
  setWords: (words: string[]) => void
}

export const useAlerts = create<AlertState>((set) => ({
  up: null,
  look: HARK_LOOK,
  words: FIRST_WORDS,
  setLook: (change) => set((s) => ({ look: { ...s.look, ...change } })),
  setWords: (words) => set({ words }),
}))

/** The room sees an alert: one is up, and the screen is neither blank nor off. */
export const alertShows = (s: Pick<AlertState, "up">) => s.up !== null && !s.up.hidden

const FILE = "alerts.json"
let hydration: Promise<void> | null = null
let file: Store | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()

/** Write the look and the words now if a write is waiting, and wait for it. */
export function flushAlerts(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() =>
      saveOrReport(FILE, "alert look and words", async () => {
        const { look, words } = useAlerts.getState()
        await file?.set("look", look)
        await file?.set("words", words)
        await file?.save()
      }),
    )
  }
  return pendingSave
}

/** Load once, then save a moment after each change. A file that can't be read is left alone on disk. */
export function hydrateAlerts(): Promise<void> {
  hydration ??= (async () => {
    try {
      file = await openStore(FILE)
      const [look, words] = [await file.get("look"), await file.get("words")]
      useAlerts.setState({ look: readLook(look), words: readWords(words) })
    } catch (e) {
      console.error("[alerts] the look and words were not loaded", e)
      notify.error("Your alert look and saved words did not load", {
        detail:
          "Alerts start with Hark's own look, and changes are not saved this session, so the saved copy is kept.",
      })
      return
    }
    useAlerts.subscribe((s, prev) => {
      if (s.look === prev.look && s.words === prev.words) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => void flushAlerts(), 500)
    })
  })()
  return hydration
}
