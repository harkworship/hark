import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { on } from "@/engine/tauri"
import { notify } from "@/engine/notify"
import { bibleActions } from "@/hooks/use-bible"
import { useBibleStore } from "@/stores"
import { songActions } from "@/hooks/use-songs"
import { forgetSongs } from "@/search/data"
import type { HymnalInfo, Translation } from "@/types"

/**
 * Bibles and hymnals to add with one press, from the list in the public
 * hark-packs repository. Setup, Settings > Bible version and Manage hymnals
 * show it. Packs are a few MB at most, so one downloads in seconds and goes
 * straight in.
 */

export interface CatalogueBible {
  abbreviation: string
  title: string
  language: string
  license: string
  bytes: number
}

export interface CatalogueHymnal {
  /** The slug of the pack's first hymnal. Any others start with `id-`. */
  id: string
  name: string
  /** Every language in the pack, first one first. */
  languages: string[]
  license: string
  /** Hymns in the first hymnal. */
  songs: number
  bytes: number
}

interface Progress {
  received: number
  total: number
  /** "install" once it has arrived and goes into the database. */
  stage: "download" | "install"
}

type ListState = "idle" | "loading" | "offline" | "failed" | "done"

interface PacksState {
  bibles: CatalogueBible[]
  hymnals: CatalogueHymnal[]
  listState: ListState
  /** Why the list didn't load, when it wasn't just the internet. */
  listError: string | null
  /** Packs downloading now, by `bibleKey` or `hymnalKey`. */
  adding: Record<string, Progress>
  /** Packs whose download stopped, with why, by key. */
  stopped: Record<string, string>
  /** The added Bible being removed. */
  removing: number | null
}

const START: PacksState = {
  bibles: [],
  hymnals: [],
  listState: "idle",
  listError: null,
  adding: {},
  stopped: {},
  removing: null,
}

export const usePacks = create<PacksState>(() => START)

/** How a Bible is keyed in `adding`, `stopped` and the download events. */
export const bibleKey = (abbreviation: string) => `bible:${abbreviation}`
export const hymnalKey = (id: string) => `hymnal:${id}`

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

/** Names churches use where the browser's differ. It calls "tw" Akan. */
const SAID: Record<string, string> = { tw: "Twi" }

/** "German" for "de", or the code itself when the browser doesn't know it. */
export function languageName(code: string): string {
  if (SAID[code]) return SAID[code]
  try {
    return languages.of(code) ?? code
  } catch {
    return code
  }
}

/** True when a hymnal on this computer came from this pack. */
export function fromPack(slug: string, id: string): boolean {
  return slug === id || slug.startsWith(`${id}-`)
}

/** A copy without one key. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

let listRequest: Promise<void> | null = null

interface PackList {
  bibles?: CatalogueBible[]
  hymnals?: CatalogueHymnal[]
}

/**
 * Download one pack, showing how far it has got. Says it is ready, or keeps
 * why it stopped for the tile and says that instead.
 */
async function add<T>(
  key: string,
  name: string,
  install: () => Promise<T>,
  ready: (added: T) => Promise<{ title: string; detail: string } | null>,
): Promise<void> {
  if (usePacks.getState().adding[key]) return
  const stopped = without(usePacks.getState().stopped, key)
  setAdding(key, { received: 0, total: 0, stage: "download" })
  usePacks.setState({ stopped })
  const off = on<Progress & { pack: string }>("pack_download", (p) => {
    if (p.pack !== key) return
    if (!usePacks.getState().adding[key]) return
    setAdding(key, { received: p.received, total: p.total, stage: p.stage })
  })
  try {
    const added = await install()
    const notice = await ready(added)
    setAdding(key, null)
    if (notice) notify.success(notice.title, { id: key, detail: notice.detail })
  } catch (e) {
    const why = reason(e)
    setAdding(key, null)
    usePacks.setState((s) => ({ stopped: { ...s.stopped, [key]: why } }))
    notify.error(`${name} didn't download`, { id: key, detail: why })
  } finally {
    off()
  }
}

export const packs = {
  /** Fetch the list. Calls while one is out share it. */
  loadList(): Promise<void> {
    if (listRequest) return listRequest
    const first = usePacks.getState().listState === "idle"
    if (first) usePacks.setState({ listState: "loading" })
    listRequest = invoke<PackList>("pack_catalogue")
      .then(
        (list) =>
          usePacks.setState({
            bibles: Array.isArray(list?.bibles) ? list.bibles : [],
            hymnals: Array.isArray(list?.hymnals) ? list.hymnals : [],
            listState: "done",
            listError: null,
          }),
        (e: unknown) => {
          const why = reason(e)
          // Gone offline since: Add still shows, and each press says why it stopped.
          if (why.startsWith(OFFLINE) && usePacks.getState().listState === "done") return
          usePacks.setState(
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
  addBible(abbreviation: string): Promise<void> {
    return add(
      bibleKey(abbreviation),
      abbreviation,
      () => invoke<Translation>("add_bible", { abbreviation }),
      async (bible) => {
        // The list of Bibles first, so the new one never shows as missing.
        // If the list won't load, the new one goes in the list shown anyway.
        await bibleActions.loadTranslations().catch((e: unknown) => {
          console.error(e)
          const { translations, setTranslations } = useBibleStore.getState()
          if (!translations.some((t) => t.id === bible.id))
            setTranslations([...translations, bible])
        })
        return {
          title: `${bible.abbreviation} is ready`,
          detail: "Choose it in Search or Settings > Bible version.",
        }
      },
    )
  },

  /** Download a hymnal from the list and add every language in it. */
  addHymnal(id: string): Promise<void> {
    const name = usePacks.getState().hymnals.find((h) => h.id === id)?.name ?? "The hymnal"
    return add(
      hymnalKey(id),
      name,
      () => invoke<HymnalInfo[]>("add_hymnal", { id }),
      async () => {
        forgetSongs()
        // When the list won't load, its own notice says so and offers Try
        // again, so this one doesn't say ready over it.
        if (!(await songActions.loadHymnals())) return null
        return { title: `${name} is ready`, detail: "Find it in Library > Songs." }
      },
    )
  },

  /** Remove an added Bible. Hark won't remove the one in use. */
  async remove(bible: Translation): Promise<void> {
    if (usePacks.getState().removing !== null) return
    usePacks.setState({ removing: bible.id })
    try {
      await invoke("remove_bible", { translationId: bible.id })
      await bibleActions.loadTranslations().catch((e: unknown) => {
        console.error(e)
        const { translations, setTranslations } = useBibleStore.getState()
        setTranslations(translations.filter((t) => t.id !== bible.id))
      })
    } catch (e) {
      notify.error(`${bible.abbreviation} wasn't removed`, {
        id: bibleKey(bible.abbreviation),
        detail: reason(e),
      })
    } finally {
      usePacks.setState({ removing: null })
    }
  },

  /** For tests. */
  reset(): void {
    listRequest = null
    usePacks.setState(START)
  },
}

function setAdding(key: string, progress: Progress | null) {
  usePacks.setState((s) => {
    const rest = without(s.adding, key)
    return { adding: progress ? { ...rest, [key]: progress } : rest }
  })
}

/** How often a view showing the list asks again while it's offline. */
const RETRY_MS = 15_000

/**
 * Load the list each time a view that shows it opens, so it is never stale,
 * and keep asking while the computer is offline or the list failed, so Add
 * comes back on its own.
 */
export function watchList(): () => void {
  void packs.loadList()
  const timer = window.setInterval(() => {
    const now = usePacks.getState().listState
    if (now === "offline" || now === "failed") void packs.loadList()
  }, RETRY_MS)
  return () => window.clearInterval(timer)
}
