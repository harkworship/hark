import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { on } from "@/engine/tauri"
import { notify } from "@/engine/notify"
import { bibleActions } from "@/hooks/use-bible"
import type { Translation } from "@/types"

/**
 * Bibles to add with one press, from the list in the public hark-packs
 * repository. Setup and Settings > Bible version both show it. A pack is about
 * 1.3 MB, so it downloads in a few seconds and goes straight in.
 */

export interface CatalogueBible {
  abbreviation: string
  title: string
  language: string
  license: string
  bytes: number
}

interface Progress {
  received: number
  total: number
  /** "install" once it has arrived and goes into the Bible database. */
  stage: "download" | "install"
}

type ListState = "idle" | "loading" | "offline" | "failed" | "done"

interface BiblePacksState {
  list: CatalogueBible[]
  listState: ListState
  /** Why the list didn't load, when it wasn't just the internet. */
  listError: string | null
  /** Bibles downloading now, by abbreviation. */
  adding: Record<string, Progress>
  /** Bibles whose download stopped, with why, by abbreviation. */
  stopped: Record<string, string>
  /** The added Bible being removed. */
  removing: number | null
}

const START: BiblePacksState = {
  list: [],
  listState: "idle",
  listError: null,
  adding: {},
  stopped: {},
  removing: null,
}

export const useBiblePacks = create<BiblePacksState>(() => START)

/** The start of the backend's reply when it can't reach the internet. */
const OFFLINE = "Hark couldn't reach the internet"

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** "1.3 MB". The packs are small enough that a decimal place matters. */
export function packSize(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

const languages = new Intl.DisplayNames(undefined, { type: "language" })

/** "German" for "de", or the code itself when the browser doesn't know it. */
export function languageName(code: string): string {
  try {
    return languages.of(code) ?? code
  } catch {
    return code
  }
}

/** A copy without one key. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

let listRequest: Promise<void> | null = null

export const biblePacks = {
  /** Fetch the list. Calls while one is out share it. */
  loadList(): Promise<void> {
    if (listRequest) return listRequest
    const first = useBiblePacks.getState().listState === "idle"
    if (first) useBiblePacks.setState({ listState: "loading" })
    listRequest = invoke<CatalogueBible[]>("bible_catalogue")
      .then(
        (list) =>
          useBiblePacks.setState({
            list: Array.isArray(list) ? list : [],
            listState: "done",
            listError: null,
          }),
        (e: unknown) => {
          const why = reason(e)
          useBiblePacks.setState(
            why.startsWith(OFFLINE)
              ? { listState: "offline", listError: null }
              : { listState: "failed", listError: why },
          )
        },
      )
      .finally(() => {
        listRequest = null
      })
    return listRequest
  },

  /** Download a Bible from the list and add it. */
  async add(abbreviation: string): Promise<void> {
    if (useBiblePacks.getState().adding[abbreviation]) return
    const stopped = without(useBiblePacks.getState().stopped, abbreviation)
    setAdding(abbreviation, { received: 0, total: 0, stage: "download" })
    useBiblePacks.setState({ stopped })
    const off = on<Progress & { abbreviation: string }>("bible_download", (p) => {
      if (p.abbreviation !== abbreviation) return
      if (!useBiblePacks.getState().adding[abbreviation]) return
      setAdding(abbreviation, { received: p.received, total: p.total, stage: p.stage })
    })
    try {
      const bible = await invoke<Translation>("add_bible", { abbreviation })
      // The list of Bibles first, so the new one never shows as missing.
      await bibleActions.loadTranslations().catch((e: unknown) => console.error(e))
      setAdding(abbreviation, null)
      notify.success(`${bible.abbreviation} is ready`, {
        id: `bible-${abbreviation}`,
        detail: "Choose it in Search or Settings > Bible version.",
      })
    } catch (e) {
      const why = reason(e)
      setAdding(abbreviation, null)
      useBiblePacks.setState((s) => ({ stopped: { ...s.stopped, [abbreviation]: why } }))
      notify.error(`${abbreviation} didn't download`, { id: `bible-${abbreviation}`, detail: why })
    } finally {
      off()
    }
  },

  /** Remove an added Bible. Hark won't remove the one in use. */
  async remove(bible: Translation): Promise<void> {
    if (useBiblePacks.getState().removing !== null) return
    useBiblePacks.setState({ removing: bible.id })
    try {
      await invoke("remove_bible", { translationId: bible.id })
      await bibleActions.loadTranslations().catch((e: unknown) => console.error(e))
    } catch (e) {
      notify.error(`${bible.abbreviation} wasn't removed`, {
        id: `bible-${bible.abbreviation}`,
        detail: reason(e),
      })
    } finally {
      useBiblePacks.setState({ removing: null })
    }
  },

  /** For tests. */
  reset(): void {
    listRequest = null
    useBiblePacks.setState(START)
  },
}

function setAdding(abbreviation: string, progress: Progress | null) {
  useBiblePacks.setState((s) => {
    const rest = without(s.adding, abbreviation)
    return { adding: progress ? { ...rest, [abbreviation]: progress } : rest }
  })
}

/** How often a view showing the list asks again while it's offline. */
const RETRY_MS = 15_000

/**
 * Load the list when a view that shows it opens, and keep asking while the
 * computer is offline or the list failed, so Add comes back on its own.
 */
export function watchList(): () => void {
  const s = useBiblePacks.getState().listState
  if (s !== "done") void biblePacks.loadList()
  const timer = window.setInterval(() => {
    const now = useBiblePacks.getState().listState
    if (now === "offline" || now === "failed") void biblePacks.loadList()
  }, RETRY_MS)
  return () => window.clearInterval(timer)
}
