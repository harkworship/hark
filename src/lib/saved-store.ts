import { invoke } from "@tauri-apps/api/core"
import { load, type Store } from "@tauri-apps/plugin-store"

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
