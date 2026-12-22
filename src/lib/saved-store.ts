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
 * Run a save of the saved data file `name` and tell the operator if it fails,
 * for example on a full disk. Each file has one message, so repeated failures
 * replace it instead of stacking. `what` names the data as the operator
 * knows it. The next change tries the save again.
 */
export async function saveOrReport(
  name: string,
  what: string,
  save: () => Promise<unknown>,
): Promise<void> {
  try {
    await save()
  } catch (e) {
    console.error(`[saved-data] ${name} was not saved`, e)
    // Some reasons are whole sentences and some are not.
    const reason = String(e).replace(/\.$/, "")
    notify.error(`Could not save the ${what}`, {
      id: `save-failed:${name}`,
      detail: `${reason}. Recent changes are not on disk and are lost if Hark closes before a save works. Hark tries again on the next change.`,
    })
  }
}
