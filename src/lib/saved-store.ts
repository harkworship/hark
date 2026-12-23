import { invoke } from "@tauri-apps/api/core"
import { load, type Store } from "@tauri-apps/plugin-store"
import { notify } from "@/engine/notify"

/**
 * Open a saved data file through tauri-plugin-store, but only if it parses.
 * The plugin opens an empty store when it cannot parse a file, and a save
 * would then write over it. The backend checks first, keeps a copy of a file
 * that does not parse, and rejects, so this rejects before the store opens.
 */
export async function openStore(name: string): Promise<Store> {
  await invoke("check_saved_file", { name })
  return load(name, { autoSave: false, defaults: {} })
}

/**
 * The items of a saved list that pass `check`, and how many didn't. One bad
 * item doesn't cost the operator the rest of the list. The list is written
 * without it from then on, so a copy of the file is kept first. Rejects when
 * that copy can't be made or `items` is not a list, and startup then leaves
 * the file alone.
 */
export async function soundItems<T>(
  name: string,
  what: string,
  items: unknown,
  check: (x: unknown) => boolean,
): Promise<{ sound: T[]; leftOut: number }> {
  if (!Array.isArray(items)) throw new Error(`The saved ${what} are not a list`)
  const sound = items.filter((x: unknown): x is T => check(x))
  const leftOut = items.length - sound.length
  if (leftOut > 0) await invoke("keep_saved_copy", { name })
  return { sound, leftOut }
}

/** The files whose last save failed. Their messages go once a save works. */
const unsaved = new Set<string>()

/**
 * Run a save of the saved data file `name` and tell the operator if it fails,
 * for example on a full disk. Each file has one message, so repeated failures
 * replace it instead of stacking, and a save that works takes it away. `what`
 * names the data as the operator knows it. The next change tries the save again.
 */
export async function saveOrReport(
  name: string,
  what: string,
  save: () => Promise<unknown>,
): Promise<void> {
  const id = `save-failed:${name}`
  try {
    await save()
    if (unsaved.delete(name)) notify.clear(id)
  } catch (e) {
    unsaved.add(name)
    console.error(`[saved-data] ${name} was not saved`, e)
    // Some reasons are whole sentences and some are not.
    const reason = String(e).replace(/\.$/, "")
    notify.error(`Could not save the ${what}`, {
      id,
      detail: `${reason}. Recent changes are not on disk and are lost if Hark closes before a save works. Hark tries again on the next change.`,
    })
  }
}
