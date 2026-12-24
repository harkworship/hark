/**
 * The deck library persists as one folder per deck, decks/<id>/deck.json, with
 * an index beside them. Pictures live in the shared deck-media folder and a
 * deck names them by ref. The work runs in Rust, off the main thread.
 */
import { saveOrReport } from "@/lib/saved-store"
import { isPresentation } from "@/lib/saved-shape"
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import type { Presentation, Slide } from "@/types"
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import { migratePresentation } from "@/lib/presentation-migrate"
import { usePresentationStore } from "./store"
import { SAVE_DEBOUNCE_MS, tryMove } from "./move-pictures"
import { defaultMaster } from "./new-parts"

interface DecksOpened {
  decks: string[]
  /** Decks Rust couldn't read, with the name each had at its last save if known. */
  skipped: { id: string; title: string | null }[]
  moved: number
}
interface DecksWritten {
  failed: { id: string; error: string }[]
  indexError: string | null
}

interface ItemsTrigger {
  items: Presentation[]
  isEditorOpen: boolean
}

let libHydration: Promise<(string | null)[]> | null = null
let libTimer: ReturnType<typeof setTimeout> | null = null
/** The library's last write. It resolves true once that write reached the disk. */
let libPending: Promise<boolean> = Promise.resolve(true)
/** True when the last library write failed, so the next flush writes again. */
let libUnsaved = false
/** Each deck as the disk last held it. Null until hydration reads the library. */
let savedById: Map<string, Presentation> | null = null
/** The library's order as the disk last held it. */
let savedOrder: string[] = []
/** `savedById` as a list, for the cleanup of rendered decks. */
let savedItems: Presentation[] | null = null
/**
 * Decks handed to the last write. A write that failed may still have landed,
 * so the cleanup of rendered decks treats their slide paths as held.
 */
let heldItems: Presentation[] = []
/** Decks on disk that did not load. They are never written or deleted. */
const skippedIds = new Set<string>()
/** Whether the library on disk held decks and all of them loaded. */
let fileHadItems = false
/** Whether `savedItems` is what the disk holds. It is once the library has loaded. */
let libKnown = false

/** Recompute a rendered-PowerPoint deck's slide image URLs from their on-disk paths. */
function rehydratePptxDeck(p: Presentation): Presentation {
  if (p.source?.kind !== "pptx") return p
  const { slidePaths, renderedAt } = p.source
  return {
    ...p,
    slides: p.slides.map((s, i) =>
      slidePaths[i] && s.background.type === "image"
        ? {
            ...s,
            background: {
              ...s.background,
              // `?v=` busts the webview cache so an edited deck shows fresh frames.
              image: {
                src: `${convertFileSrc(slidePaths[i])}?v=${renderedAt}`,
                fit: s.background.image?.fit ?? "contain",
              },
            },
          }
        : s,
    ),
  }
}

/**
 * Load the deck library. Resolves with the names of the decks on disk that
 * didn't open, null where the name is lost too: they stay as they are, and the
 * rest work and save. Rejects only when the
 * library itself couldn't be read, and then nothing is saved this session.
 */
export function hydratePresentations(): Promise<(string | null)[]> {
  if (libHydration) return libHydration
  libHydration = (async () => {
    const opened = await invoke<DecksOpened>("decks_open")
    const loaded: Presentation[] = []
    const unopened = opened.skipped.map((d) => d.title)
    for (const { id } of opened.skipped) skippedIds.add(id)
    for (const text of opened.decks) {
      let deck: unknown
      try {
        deck = JSON.parse(text)
      } catch {
        deck = null
      }
      if (isPresentation(deck)) {
        loaded.push(deck as Presentation)
      } else {
        // A deck that is not valid stays on disk as it is. Its id is kept
        // out of every later write and delete.
        const { id, title } = (deck ?? {}) as { id?: unknown; title?: unknown }
        unopened.push(typeof title === "string" ? title : null)
        if (typeof id === "string") skippedIds.add(id)
      }
    }
    const ids = new Set(loaded.map((p) => p.id))
    const withSample = ids.has(SAMPLE_PRESENTATION.id) ? loaded : [...loaded, SAMPLE_PRESENTATION]
    const migrated = withSample
      // Bring decks from older versions up to date: master defaults, Studio fields.
      .map((p) => migratePresentation(p, defaultMaster))
      // Rendered-PowerPoint decks store slide PNG paths; recompute their
      // display URLs from disk (asset URLs aren't persisted, like media).
      .map(rehydratePptxDeck)
    usePresentationStore.setState({ items: migrated })
    // The sample is part of the baseline, so it is only written once edited.
    savedById = new Map(migrated.map((p) => [p.id, p]))
    savedOrder = loaded.map((p) => p.id)
    // What the files name, as they were read, before frames are re-pointed.
    savedItems = loaded
    fileHadItems = unopened.length === 0 && loaded.length > 0
    // A deck that did not load may name render folders nobody can see.
    libKnown = unopened.length === 0
    usePresentationStore.subscribe((state: ItemsTrigger, prev: ItemsTrigger) => {
      if (prev.isEditorOpen && !state.isEditorOpen) slideTexts = new Map()
      if (state.items === prev.items) return
      if (libTimer) clearTimeout(libTimer)
      libTimer = setTimeout(writeLibrary, SAVE_DEBOUNCE_MS)
    })
    return unopened
  })()
  return libHydration
}

/** Whether the library loaded. One that didn't is never written this session. */
export const libraryLoaded = () => savedById !== null

/** Runs before each library write, which waits for it. False stops the write. */
let beforeLibraryWrite: () => Promise<unknown> = () => Promise.resolve()

/** Whether a schedule row copies a deck that `decks` leaves out. */
let needsScheduleFirst: (decks: Presentation[]) => boolean = () => false

/**
 * Have each library write wait for `fn` first. The schedule uses this so a
 * row's copy of a deck is on disk before the deck's delete is.
 */
export function writeBeforeLibrary(
  fn: () => Promise<unknown>,
  when: (decks: Presentation[]) => boolean,
): void {
  beforeLibraryWrite = fn
  needsScheduleFirst = when
}

function writeLibrary(): Promise<boolean> {
  if (libTimer) clearTimeout(libTimer)
  libTimer = null
  libPending = libPending.then(async () => {
    // A write that leaves out a deck a schedule row still copies waits for
    // the schedule first, so the row's copy is on disk before the deck is
    // gone. A failed schedule write holds that library write back. A write
    // that keeps every scheduled deck does not wait, so the library holds a
    // re-render the schedule file does not yet name.
    if (
      needsScheduleFirst(usePresentationStore.getState().items) &&
      (await beforeLibraryWrite()) === false
    ) {
      libUnsaved = true
      return false
    }
    return persistItems(usePresentationStore.getState().items)
  })
  return libPending
}

/**
 * Write the library now instead of after the pause, and wait for it. Resolves
 * true only once the latest decks are on disk, and false if the write failed
 * or the library never loaded.
 */
export async function flushPresentations(): Promise<boolean> {
  // A load that failed was reported at startup. The flush answers false, so
  // Done and a quit ask instead of failing.
  if (libHydration) await libHydration.catch(() => {})
  if (savedById === null) return false
  return libTimer || libUnsaved ? writeLibrary() : libPending
}

/** Each slide of the open deck as text, from its last write. Empty while the Studio is closed. */
let slideTexts = new Map<Slide, string>()

/**
 * `JSON.stringify(deck)`. The Studio saves after every pause, and an edit
 * leaves the other slides the same objects, so their text is used again: a
 * deck of 200 slides takes long enough to skip frames.
 */
function deckText(deck: Presentation): string {
  const slides = deck.slides.map((s) => slideTexts.get(s) ?? JSON.stringify(s))
  slideTexts = new Map(
    usePresentationStore.getState().isEditorOpen ? deck.slides.map((s, i) => [s, slides[i]!]) : [],
  )
  const fields = Object.entries(deck).flatMap(([key, value]) => {
    const text = key === "slides" ? `[${slides.join()}]` : JSON.stringify(value)
    return text === undefined ? [] : [`${JSON.stringify(key)}:${text}`]
  })
  return `{${fields.join()}}`
}

/**
 * Save the library. Only decks that changed since the last write are sent,
 * and a deck on disk that is gone from `items` is deleted. Resolves true once
 * the disk holds `items`.
 */
async function persistItems(items: Presentation[]): Promise<boolean> {
  let saved = false
  await saveOrReport("decks", "presentations", async () => {
    const base = savedById
    if (!base) throw new Error("The presentations did not load, so nothing was written.")
    const here = new Set(items.map((p) => p.id))
    const changed = items.filter((p) => base.get(p.id) !== p && !skippedIds.has(p.id))
    const deletes = [...base.keys()].filter((id) => !here.has(id) && !skippedIds.has(id))
    const order = items.map((p) => p.id)
    const sameOrder =
      order.length === savedOrder.length && order.every((id, i) => id === savedOrder[i])
    if (changed.length === 0 && deletes.length === 0 && sameOrder) {
      saved = true
      return
    }
    // Pictures still embedded as data URLs move out of each deck first.
    const toSave: { sent: Presentation; original: Presentation }[] = []
    for (const original of changed) {
      const moved = await tryMove(original)
      toSave.push({ sent: moved.value, original })
    }
    heldItems = toSave.map((d) => d.sent)
    const written = await invoke<DecksWritten>("decks_write", {
      saves: toSave.map((d) => ({ id: d.sent.id, json: deckText(d.sent) })),
      deletes,
      order,
    })
    const failed = new Set(written.failed.map((f) => f.id))
    const next = new Map(base)
    for (const d of toSave) if (!failed.has(d.sent.id)) next.set(d.sent.id, d.sent)
    for (const id of deletes) if (!failed.has(id)) next.delete(id)
    savedById = next
    savedItems = [...next.values()]
    if (!written.indexError) savedOrder = order
    // A deck that got its pictures moved replaces its copy in the store, so
    // the next change starts from the slim one. Only if it was not edited since.
    const swaps = toSave.filter((d) => d.sent !== d.original && !failed.has(d.sent.id))
    if (swaps.length > 0) {
      const now = usePresentationStore.getState().items
      if (swaps.some((d) => now.includes(d.original))) {
        const by = new Map(swaps.map((d) => [d.original, d.sent]))
        usePresentationStore.setState({ items: now.map((p) => by.get(p) ?? p) })
      }
    }
    if (failed.size > 0) {
      const first = written.failed[0]!
      throw new Error(
        `${failed.size} of ${toSave.length + deletes.length} presentations could not be written (${first.error})`,
      )
    }
    if (written.indexError) throw new Error(written.indexError)
    saved = true
  })
  libUnsaved = !saved
  return saved
}

/**
 * Save the library now instead of after the delay. Resolves false when the
 * save failed or the library never loaded, so the file was not written.
 */
export function saveLibraryNow(): Promise<boolean> {
  if (savedById === null) return Promise.resolve(false)
  return writeLibrary()
}

/**
 * The slide paths for PowerPoint deck `id` that the library file holds, or
 * may yet hold once a save that started lands. Null while what the file
 * holds is not known, as in a reloaded window before a save.
 */
export function savedSlidePaths(id: string): string[] | null {
  if (!libKnown) return null
  return [savedItems ?? [], heldItems].flatMap((items) => {
    const deck = items.find((p) => p.id === id)
    return deck?.source?.kind === "pptx" ? deck.source.slidePaths : []
  })
}

/** What the cleanup of rendered decks needs to know about the library on disk. */
export function libraryOnDisk(): { items: Presentation[] | null; allLoaded: boolean } {
  return { items: savedItems, allLoaded: fileHadItems }
}

/** The first boot of the process read the library from the file itself, so `savedItems` is what it holds. */
export function libraryReadFromDisk(): void {
  if (savedItems !== null && skippedIds.size === 0) libKnown = true
}
