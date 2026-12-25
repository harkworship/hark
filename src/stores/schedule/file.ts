/**
 * The schedule's file: reading it at start and saving it through
 * tauri-plugin-store. Only `items` is saved. The live and cued cursors start
 * clear, so nothing airs when the app opens.
 */
import type { Store } from "@tauri-apps/plugin-store"
import type { ScheduleItem } from "@/types"
import { openStore, saveOrReport, soundItems } from "@/lib/saved-store"
import { withMasterDefaults, withSavedVolume } from "@/lib/saved-shape"
import { writeBeforeLibrary } from "@/stores/presentation-store"
import { migrateScheduleItems, isScheduleItem } from "./saved-items"
import { useScheduleStore } from "./store"

let tauriStore: Store | null = null
let hydrationPromise: Promise<number> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
/** The schedule's last write. It resolves true once that write reached the disk. */
let pendingSave: Promise<boolean> = Promise.resolve(true)
/** True when the last write failed, so the next flush writes again. */
let scheduleUnsaved = false
/** The schedule as the file last held it. Null until hydration reads it. */
let savedItems: ScheduleItem[] | null = null
/**
 * The schedule last handed to the store plugin, from the start of its save.
 * The plugin keeps it in memory and writes it on a later save and when Hark
 * exits, so it can reach the file while its save runs or after it failed.
 */
let heldItems: ScheduleItem[] | null = null
/**
 * Whether `savedItems` is what the schedule file holds. It is once a save in
 * this window wrote the file, or when this window is the first of the process
 * and so read the file from disk. A reloaded window loads the store plugin's
 * copy in memory instead, which a failed save never wrote.
 */
let fileKnown = false
const SAVE_DEBOUNCE_MS = 500

async function getScheduleStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("schedule.json")
  }
  return tauriStore
}

/** Load the schedule. Resolves with how many damaged items were left out. */
export function hydrateSchedule(): Promise<number> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    let leftOut = 0
    const store = await getScheduleStore()
    const saved = await store.get("items")
    if (saved !== undefined && saved !== null) {
      // Invalid data rejects before anything is published or saved, so the
      // schedule is reported at startup and its file stays as it was.
      if (!Array.isArray(saved)) throw new Error("The saved schedule is not a list")
      const read = await soundItems<ScheduleItem>(
        "schedule.json",
        "schedule items",
        migrateScheduleItems(saved),
        isScheduleItem,
      )
      const items = read.sound
      leftOut = read.leftOut
      savedItems = items
      if (items.length > 0)
        useScheduleStore.setState({
          items: items.map((item) =>
            item.kind === "presentation"
              ? { ...item, master: withMasterDefaults(item.master) }
              : item.kind === "media"
                ? { ...item, media: withSavedVolume(item.media) }
                : item,
          ),
        })
    }
    savedItems ??= []
    useScheduleStore.subscribe((state, prev) => {
      if (state.items === prev.items) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistSchedule(useScheduleStore.getState().items))
      }, SAVE_DEBOUNCE_MS)
    })
    // A row keeps its deck's last saved copy for when the deck leaves the
    // library, so that copy reaches the disk before the library does.
    writeBeforeLibrary(flushSchedule, (decks) =>
      useScheduleStore
        .getState()
        .items.some(
          (r) => r.kind === "presentation" && !decks.some((p) => p.id === r.presentationId),
        ),
    )
    // Written without the damaged items, so the next start doesn't count them again.
    if (leftOut > 0) void saveScheduleNow()
    return leftOut
  })()
  return hydrationPromise
}

/** Save the schedule. Resolves true once the file holds `items`. */
async function persistSchedule(items: ScheduleItem[]): Promise<boolean> {
  let saved = false
  await saveOrReport("schedule.json", "service plan", async () => {
    const store = await getScheduleStore()
    const held = heldItems
    heldItems = items
    await store.set("items", items).catch((e: unknown) => {
      heldItems = held
      throw e
    })
    await store.save()
    savedItems = items
    fileKnown = true
    saved = true
  })
  scheduleUnsaved = !saved
  return saved
}

/**
 * Save the schedule now instead of after the delay. Resolves false when the
 * save failed or the schedule never loaded, so the file was not written.
 */
export function saveScheduleNow(): Promise<boolean> {
  if (savedItems === null) return Promise.resolve(false)
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  const run = pendingSave.then(() => persistSchedule(useScheduleStore.getState().items))
  pendingSave = run
  return run
}

/**
 * Write the schedule now if a save is waiting or the last one failed, and
 * wait for the write. Otherwise wait for the last one. Resolves false if the
 * write failed.
 */
export function flushSchedule(): Promise<boolean> {
  return saveTimer || scheduleUnsaved ? saveScheduleNow() : pendingSave
}

/** The items the schedule file holds, or may yet hold once a save that started lands. */
export function savedScheduleItems(): readonly ScheduleItem[] {
  return [...(savedItems ?? []), ...(heldItems ?? [])]
}

/**
 * The items the schedule file holds, or may yet hold, as `savedScheduleItems`.
 * Null while what the file holds is not known, as in a reloaded window before
 * a save.
 */
export function writtenScheduleItems(): readonly ScheduleItem[] | null {
  return fileKnown ? savedScheduleItems() : null
}

/**
 * Called when this window is the first of the process. It read the schedule
 * file from disk, so the file holds what loaded, unless it did not load.
 */
export function scheduleFileRead(): void {
  if (savedItems !== null) fileKnown = true
}
